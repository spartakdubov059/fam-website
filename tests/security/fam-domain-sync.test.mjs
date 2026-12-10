import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DOMAINS,
  comparePath,
  isPublicAssetPath,
  publicUrl,
  selectPublicPaths,
  sha256,
  verifyProductionDomains,
  verifyDomains,
} from "../../scripts/check-fam-domain-sync.mjs";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");

test("GitHub Pages stays independent and does not auto-navigate to Netlify", () => {
  const head = html.slice(0, html.indexOf("<meta charset="));
  assert.ok(head.includes("<head>"));
  assert.doesNotMatch(head, /location\.replace|fam-domain-health\.json\?t=/);
});

test("maps the same repository asset to each live domain", () => {
  assert.equal(
    publicUrl(DOMAINS[0], "school-pulse.js", "abc123"),
    "https://spartakdubov059.github.io/fam-website/school-pulse.js?fam_sync=abc123",
  );
  assert.equal(
    publicUrl(DOMAINS[1], "images/banner one.jpg", "abc123"),
    "https://famru.netlify.app/images/banner%20one.jpg?fam_sync=abc123",
  );
});

test("only shared public static assets are selected", () => {
  assert.equal(isPublicAssetPath("index.html"), true);
  assert.equal(isPublicAssetPath("assets/banner.webp"), true);
  assert.equal(isPublicAssetPath("holiday-preview/season-policy.js"), true);
  assert.equal(isPublicAssetPath("holiday-preview/assets/campaign/banner.webp"), true);
  assert.equal(isPublicAssetPath("fam-domain-health.json"), false);
  assert.equal(isPublicAssetPath("assets/fam-preview-items/example.webp"), false);
  assert.equal(isPublicAssetPath("holiday-preview/concepts/fairytale.html"), false);
  assert.equal(isPublicAssetPath("holiday-preview/index.html"), false);
  assert.equal(isPublicAssetPath("holiday-preview/shared.js"), false);
  assert.equal(isPublicAssetPath("school-pulse-demo.html"), false);
  assert.equal(isPublicAssetPath(".github/workflows/site.yml"), false);
  assert.equal(isPublicAssetPath("supabase/functions/moderate/index.ts"), false);
  assert.equal(isPublicAssetPath("../secrets.json"), false);
  assert.equal(isPublicAssetPath("/absolute/index.html"), false);
});

test("adds core FAM files and ignores host-specific and non-public paths", () => {
  const root = mkdtempSync(join(tmpdir(), "fam-domain-sync-"));
  try {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "index.html"), "<main>FAM</main>");
    writeFileSync(join(root, "school-pulse.js"), "window.FAM = true;");
    writeFileSync(join(root, "school-pulse.css"), ".fam{}");
    writeFileSync(join(root, "fam-holiday.js"), "window.FAMWinter = true;");
    writeFileSync(join(root, "fam-holiday.css"), ".winter{}");
    writeFileSync(join(root, "fam-domain-health.json"), '{"site":"famru"}');
    writeFileSync(join(root, "scripts", "check.mjs"), "console.log('test')");
    const selected = selectPublicPaths(
      ["scripts/check.mjs", "school-pulse.js", "fam-domain-health.json"],
      root,
    );
    assert.deepEqual(selected, ["fam-holiday.css", "fam-holiday.js", "index.html", "school-pulse.css", "school-pulse.js"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compares a live response with the expected source digest", async () => {
  const body = Buffer.from("FAM release");
  const fetchMatching = async () => new Response(body, { status: 200 });
  const fetchStale = async () => new Response("old release", { status: 200 });
  const matching = await comparePath(fetchMatching, DOMAINS[1], "index.html", sha256(body), "release");
  const stale = await comparePath(fetchStale, DOMAINS[1], "index.html", sha256(body), "release");
  assert.equal(matching.matches, true);
  assert.equal(stale.matches, false);
});

test("reports unavailable or missing deploy files as mismatches", async () => {
  const fetchMissing = async () => new Response("not found", { status: 404 });
  const result = await comparePath(fetchMissing, DOMAINS[0], "index.html", sha256("FAM"), "release");
  assert.equal(result.ok, false);
  assert.equal(result.status, 404);
  assert.equal(result.matches, false);
});

test("reports the host, path, status, and digest when a deployed file is stale", async () => {
  const root = mkdtempSync(join(tmpdir(), "fam-domain-sync-mismatch-"));
  try {
    writeFileSync(join(root, "index.html"), "expected release");
    const fetchImpl = async url => url.startsWith(DOMAINS[0].origin)
      ? new Response("expected release", { status: 200 })
      : new Response("stale release", { status: 200 });

    await assert.rejects(
      verifyDomains({ paths: ["index.html"], root, fetchImpl, cacheKey: "test", timeoutMs: 100, intervalMs: 1000 }),
      error => {
        assert.match(error.message, /Netlify index\.html: status=200/);
        assert.match(error.message, /sha256=[a-f0-9]{12}, expected=[a-f0-9]{12}/);
        assert.doesNotMatch(error.message, /GitHub Pages index\.html/);
        return true;
      },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("verifies Pages as the publisher and checks legacy Netlify only once", async () => {
  const root = mkdtempSync(join(tmpdir(), "fam-pages-primary-first-"));
  try {
    const expected = new Map([
      ["index.html", "current release"],
      ["school-pulse.js", "current js"],
      ["school-pulse.css", "current css"],
      ["fam-holiday.js", "current winter js"],
      ["fam-holiday.css", "current winter css"],
    ]);
    for (const [file, body] of expected) writeFileSync(join(root, file), body);
    const calls = { pages: 0, netlify: 0 };
    const fetchImpl = async url => {
      const urlObject = new URL(url);
      const filename = urlObject.pathname.split("/").at(-1);
      const isNetlify = urlObject.hostname === "famru.netlify.app";
      calls[isNetlify ? "netlify" : "pages"] += 1;
      const body = expected.get(filename) || "unknown";
      return new Response(isNetlify && filename === "index.html" ? "old release" : body, { status: 200 });
    };

    const result = await verifyProductionDomains({
      paths: ["index.html"], root, fetchImpl, cacheKey: "paused-test",
      timeoutMs: 0, intervalMs: 1,
    });
    assert.equal(result.pagesState, "synced");
    assert.equal(result.netlifyState, "paused-stale");
    assert.equal(result.results.filter(item => item.domain === "GitHub Pages").every(item => item.matches), true);
    const stale = result.results.filter(item => item.domain === "Netlify");
    assert.equal(stale.some(item => !item.matches), true);
    assert.equal(calls.pages, 5);
    assert.equal(calls.netlify, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed legacy Netlify check does not block the Pages publisher", async () => {
  const root = mkdtempSync(join(tmpdir(), "fam-domain-legacy-outage-"));
  try {
    writeFileSync(join(root, "index.html"), "current release");
    const fetchImpl = async url => url.startsWith("https://famru.netlify.app")
      ? new Response("stale release", { status: 200 })
      : new Response("current release", { status: 200 });
    const result = await verifyProductionDomains({
      paths: ["index.html"], root, fetchImpl, cacheKey: "paused-outage",
      timeoutMs: 0, intervalMs: 1,
    });
    assert.equal(result.netlifyState, "paused-stale");
    assert.equal(result.pagesState, "synced");
    assert.equal(result.results.find(item => item.domain === "GitHub Pages").matches, true);
    assert.equal(result.results.find(item => item.domain === "Netlify").matches, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stale Pages content fails the required publisher check", async () => {
  const root = mkdtempSync(join(tmpdir(), "fam-domain-stale-pages-"));
  try {
    writeFileSync(join(root, "index.html"), "current release");
    const fetchImpl = async url => new URL(url).hostname === "famru.netlify.app"
      ? new Response("current release", { status: 200 })
      : new Response("stale release", { status: 200 });
    await assert.rejects(
      verifyProductionDomains({
        paths: ["index.html"], root, fetchImpl, cacheKey: "active-netlify",
        timeoutMs: 0, intervalMs: 1,
      }),
      /GitHub Pages index\.html: status=200/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
