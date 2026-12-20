import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildFAMNetlifyRelease, CORE_FILES } from "../../scripts/build-fam-netlify-release.mjs";
const netlifyWorkflow = readFileSync(new URL("../../.github/workflows/fam-netlify-production.yml", import.meta.url), "utf8");

test("Netlify publishing is optional, manual, and separately approved", () => {
  assert.match(netlifyWorkflow, /workflow_dispatch:/);
  assert.doesNotMatch(netlifyWorkflow, /\n  push:/);
  assert.match(netlifyWorkflow, /approve_netlify_publish:[\s\S]*type: boolean[\s\S]*default: false/);
  assert.match(netlifyWorkflow, /FAM_NETLIFY_PUBLISH_ENABLED != 'true'/);
  assert.match(netlifyWorkflow, /FAM_NETLIFY_PUBLISH_ENABLED == 'true'/);
  assert.match(netlifyWorkflow, /GitHub Pages publisher is independent/);
  assert.match(netlifyWorkflow, /inputs\.approve_netlify_publish == true/);
  const publishJob = netlifyWorkflow.slice(netlifyWorkflow.indexOf("  publish:"));
  assert.ok(publishJob.includes("github.ref == 'refs/heads/main'"));
  assert.match(publishJob, /--auth-proxy-production/);
  assert.match(publishJob, /NETLIFY_AUTH_TOKEN: \$\{\{ secrets\.NETLIFY_AUTH_TOKEN \}\}/);
});

test("Netlify deploy contains only the public FAM app, never CI, Git or database files", () => {
  const root = mkdtempSync(join(tmpdir(), "fam-netlify-release-"));
  try {
    mkdirSync(join(root, "assets"));
    mkdirSync(join(root, "assets", "fam-preview-items"));
    mkdirSync(join(root, "holiday-preview", "assets", "campaign"), { recursive: true });
    mkdirSync(join(root, "holiday-preview", "concepts"), { recursive: true });
    mkdirSync(join(root, ".well-known"));
    mkdirSync(join(root, ".github"));
    mkdirSync(join(root, "supabase"));
    mkdirSync(join(root, ".git"));
    for (const file of CORE_FILES) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file),
        file === "fam-domain-health.json" ? '{"site":"famru","ok":true}' : "FAM test");
    }
    writeFileSync(join(root, "banner-1.webp"), "public artwork");
    writeFileSync(join(root, "volna-banner-01.jpg"), "Volna campaign artwork");
    writeFileSync(join(root, "assets", "fam-art.svg"), "<svg/>");
    writeFileSync(join(root, "assets", "fam-preview-items", "synthetic-listing.webp"), "synthetic preview photo");
    writeFileSync(join(root, "holiday-preview", "assets", "campaign", "fairytale-banner-original-1.webp"), "seasonal campaign artwork");
    writeFileSync(join(root, "holiday-preview", "concepts", "fairytale.html"), "preview-only concept page");
    writeFileSync(join(root, "holiday-preview", "index.html"), "preview-only site page");
    writeFileSync(join(root, ".well-known", "fam-domain-health.json"), '{"site":"famru","ok":true}');
    writeFileSync(join(root, ".github", "workflow.yml"), "private CI");
    writeFileSync(join(root, "supabase", "schema.sql"), "private migrations");
    writeFileSync(join(root, ".git", "config"), "private repo metadata");
    const published = buildFAMNetlifyRelease({root});
    for (const expected of [
      "index.html", "school-pulse.js", "school-pulse.css", "price-format.js",
      "fam-holiday.css", "fam-holiday.js", "fam-domain-health.json", "banner-1.webp",
      "volna-banner-01.jpg", "assets/fam-art.svg",
      "holiday-preview/assets/campaign/fairytale-banner-original-1.webp",
      ".well-known/fam-domain-health.json", "_headers"
    ]) {
      assert.ok(published.includes(expected), "missing public file: " + expected);
      assert.ok(existsSync(join(root, "dist", expected)));
    }
    for (const forbidden of [".github", ".git", "supabase", "tests", "scripts"]) {
      assert.equal(existsSync(join(root, "dist", forbidden)), false);
    }
    assert.equal(published.some(file => file.startsWith("assets/fam-preview-items/")), false);
    assert.equal(existsSync(join(root, "dist", "assets", "fam-preview-items")), false);
    assert.equal(existsSync(join(root, "dist", "holiday-preview", "index.html")), false);
    assert.equal(existsSync(join(root, "dist", "holiday-preview", "concepts")), false);
    assert.equal(existsSync(join(root, "dist", "_redirects")), false, "ordinary builds must not contain a live Auth proxy");
    const headers = readFileSync(join(root, "dist", "_headers"), "utf8");
    assert.match(headers, /Access-Control-Allow-Origin: https:\/\/spartakdubov059\.github\.io/);
    assert.match(headers, /Cache-Control: no-store/);
    const production = buildFAMNetlifyRelease({root, authProxyProduction: true});
    assert.ok(production.includes("_redirects"));
    const rules = readFileSync(join(root, "dist", "_redirects"), "utf8").trim().split("\n");
    assert.deepEqual(rules, ["settings", "signup", "token", "user", "logout"].map(path =>
      "/wave-auth/" + path + " https://tfacqpljrvfpcrhdovbu.supabase.co/auth/v1/" + path + " 200!"));
    buildFAMNetlifyRelease({root});
    assert.equal(existsSync(join(root, "dist", "_redirects")), false, "a preview rebuild removes previous live routes");
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test("invalid readiness marker rejects release before any deploy", () => {
  const root = mkdtempSync(join(tmpdir(), "fam-netlify-marker-"));
  try {
    mkdirSync(join(root, "assets"));
    mkdirSync(join(root, "holiday-preview", "assets"), { recursive: true });
    mkdirSync(join(root, ".well-known"));
    for (const file of CORE_FILES) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file),
        file === "fam-domain-health.json" ? '{"site":"famru","ok":false}' : "FAM test");
    }
    writeFileSync(join(root, ".well-known", "fam-domain-health.json"), '{"site":"famru","ok":true}');
    assert.throws(() => buildFAMNetlifyRelease({root}), /ready=true/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});


test('font license case variants from source and deployed snapshot remain included', () => {
  for (const licenseName of ['OFL.txt', 'ofl.txt']) {
    const root = mkdtempSync(join(tmpdir(), 'fam-netlify-font-'));
    try {
      mkdirSync(join(root, 'assets'), {recursive:true});
      mkdirSync(join(root, 'holiday-preview', 'assets', 'letterpress'), {recursive:true});
      mkdirSync(join(root, '.well-known'), {recursive:true});
      for (const file of CORE_FILES) {
        mkdirSync(dirname(join(root,file)), {recursive:true});
        writeFileSync(join(root,file), file === 'fam-domain-health.json' ? '{"site":"famru","ok":true}' : 'synthetic');
      }
      writeFileSync(join(root,'.well-known','fam-domain-health.json'),'{}');
      writeFileSync(join(root,'holiday-preview','assets','letterpress','literata.ttf'),'font');
      writeFileSync(join(root,'holiday-preview','assets','letterpress',licenseName),'license');
      const files=buildFAMNetlifyRelease({root});
      assert.ok(files.includes('holiday-preview/assets/letterpress/'+licenseName));
    } finally { rmSync(root,{recursive:true,force:true}); }
  }
});
