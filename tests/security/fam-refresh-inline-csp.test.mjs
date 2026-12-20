import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { refreshInlineCsp } from "../../scripts/fam-refresh-inline-csp.mjs";

const hash = body => "'sha256-" + createHash("sha256").update(body).digest("base64") + "'";
const oldBody = "const value = 1;";
const newBody = "const value = 2;";
const html = '<meta http-equiv="Content-Security-Policy" content="script-src ' + hash(oldBody) +
  '"><script>' + oldBody + '</script><script src="sdk.js"></script>';
const config = 'Content-Security-Policy = "script-src ' + hash(oldBody) + '"';

test("derives only the changed existing script hash in both policies", () => {
  const result = refreshInlineCsp(html, html.replace(oldBody, newBody), config, config);
  assert.equal(result.html, html.replace(oldBody, newBody).replace(hash(oldBody), hash(newBody)));
  assert.equal(result.config, config.replace(hash(oldBody), hash(newBody)));
});

test("rejects policy, config, script structure and external script changes", () => {
  for (const [after, current] of [
    [html.replace("script-src", "script-src *"), config],
    [html.replace(oldBody, newBody), config + "\nextra"],
    [html + "<script>alert(1)</script>", config],
    [html.replace("sdk.js", "other.js"), config],
    [html.replace("</script><script src=", "</script><script src=") .replace(oldBody, newBody).replace(hash(oldBody), hash(newBody)), config],
  ]) assert.throws(() => refreshInlineCsp(html, after, config, current));
});

test("updates the repository policy for a real inline script without broadening it", () => {
  const before = readFileSync("index.html", "utf8");
  const config = readFileSync("netlify.toml", "utf8");
  const after = before.replace("return 'только что'", "return 'сейчас'");
  assert.notEqual(after, before);
  const result = refreshInlineCsp(before, after, config, config);
  assert.notEqual(result.html, after);
  assert.notEqual(result.config, config);
});
