import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { buildFAMPagesRelease } from "../../scripts/build-fam-pages-release.mjs";
import { CORE_FILES } from "../../scripts/fam-release-bundle.mjs";

const pagesWorkflow = readFileSync(new URL("../../.github/workflows/fam-pages-production.yml", import.meta.url), "utf8");
const netlifyWorkflow = readFileSync(new URL("../../.github/workflows/fam-netlify-production.yml", import.meta.url), "utf8");

test("GitHub Pages release is main-only and automatic after the approved merge", () => {
  assert.match(pagesWorkflow, /workflow_dispatch:/);
  assert.match(pagesWorkflow, /\n  push:[\s\S]*branches: \[main\]/);
  assert.match(pagesWorkflow, /approve_pages_publish:[\s\S]*type: boolean[\s\S]*required: true[\s\S]*default: false/);
  assert.match(pagesWorkflow, /FAM_GITHUB_PAGES_ACTIONS_ENABLED == 'true'/);
  assert.match(pagesWorkflow, /github\.event_name == 'push' \|\| inputs\.approve_pages_publish == true/);
  assert.match(pagesWorkflow, /pages: write/);
  assert.match(pagesWorkflow, /id-token: write/);
  assert.match(pagesWorkflow, /name: fam-pages-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(pagesWorkflow, /artifact_name: fam-pages-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(pagesWorkflow, /actions\/deploy-pages@v4/);
});

test("routine production deploys do not depend on Netlify and legacy deploys need their own approval", () => {
  assert.doesNotMatch(netlifyWorkflow, /\n  push:/);
  assert.match(netlifyWorkflow, /approve_netlify_publish:[\s\S]*type: boolean[\s\S]*default: false/);
  assert.match(netlifyWorkflow, /inputs\.approve_netlify_publish == true/);
});

test("GitHub Pages artifact is allowlisted and excludes preview data and repository internals", () => {
  const root = mkdtempSync(join(tmpdir(), "fam-pages-release-"));
  try {
    mkdirSync(join(root, "assets", "fam-preview-items"), { recursive: true });
    mkdirSync(join(root, "holiday-preview", "assets", "campaign"), { recursive: true });
    mkdirSync(join(root, "holiday-preview", "concepts"), { recursive: true });
    mkdirSync(join(root, ".well-known"));
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    mkdirSync(join(root, "supabase", "migrations"), { recursive: true });
    mkdirSync(join(root, ".git"));
    for (const file of CORE_FILES) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "FAM public test file");
    }
    writeFileSync(join(root, "fam-holiday-config.js"),
      "/* preview-fixtures:start */viewer@example.test/* preview-fixtures:end */keepNetworkGuard()");
    writeFileSync(join(root, "banner-1.webp"), "campaign art");
    writeFileSync(join(root, "assets", "fam-art.svg"), "<svg/>");
    writeFileSync(join(root, "assets", "fam-preview-items", "synthetic.webp"), "preview only");
    writeFileSync(join(root, "holiday-preview", "assets", "campaign", "evening-banner.webp"), "campaign art");
    writeFileSync(join(root, "holiday-preview", "concepts", "preview.html"), "preview page");
    writeFileSync(join(root, ".github", "workflows", "publish.yml"), "internal automation");
    writeFileSync(join(root, "supabase", "migrations", "private.sql"), "migration");
    writeFileSync(join(root, ".git", "config"), "repository metadata");
    writeFileSync(join(root, ".well-known", "fam-domain-health.json"), '{"site":"famru","ok":true}');

    const files = buildFAMPagesRelease({ root });
    for (const expected of ["index.html", "fam-holiday.js", "fam-holiday.css", "banner-1.webp",
      "assets/fam-art.svg", "holiday-preview/assets/campaign/evening-banner.webp", ".nojekyll"]) {
      assert.ok(files.includes(expected), `missing public file ${expected}`);
      assert.ok(existsSync(join(root, "dist", expected)));
    }
    assert.equal(readFileSync(join(root,"dist","fam-holiday-config.js"),"utf8"), "keepNetworkGuard()");
    for (const forbidden of [".github", ".git", "supabase", "tests", "scripts"]) {
      assert.equal(existsSync(join(root, "dist", forbidden)), false, `${forbidden} must not ship`);
    }
    assert.equal(existsSync(join(root, "dist", "assets", "fam-preview-items")), false);
    assert.equal(existsSync(join(root, "dist", "holiday-preview", "concepts")), false);
    assert.equal(existsSync(join(root, "dist", "_headers")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
