
test("focused edit rejects an unknown function", async () => {
  const { buildFocusedEditPatch } = await import("../../scripts/local-model-focused-patch.mjs");
  assert.equal(buildFocusedEditPatch("index.html", source.source, "missing", "return date;", "return null;"), null);
});
import test from "node:test";
import assert from "node:assert/strict";
import { findFocusedFunction, isPrivateOwnerTask, ownerEvidenceReferences, modelFailureCategory } from "../../scripts/local-model-context.mjs";

const source = { path: "index.html", source: "function timeAgo(date) { return date; }\nfunction renderFeed() {}\nfunction $special() {}" };

test("owner task privacy follows the bridge key even without the optional flag", () => {
  assert.equal(isPrivateOwnerTask("owner_code_request", undefined), true);
  assert.equal(isPrivateOwnerTask("audit_accessibility", undefined), false);
  assert.equal(isPrivateOwnerTask(undefined, "true"), true);
});

test("owner report evidence contains only selected source locations", () => {
  assert.deepEqual(ownerEvidenceReferences([
    "index.html:12: private source text", "index.html:12: repeated", "js/file.js:4: source",
    "../secret:3: private", "other.js:2: private", "index.html:0: invalid",
  ], ["index.html", "js/file.js", "../secret"]), ["index.html:12", "js/file.js:4"]);
});

test("focus requires exactly one explicitly named function in one file", () => {
  assert.deepEqual(findFocusedFunction("Fix timeAgo in index.html", [source]), { path: "index.html", name: "timeAgo" });
  assert.deepEqual(findFocusedFunction("Fix $special", [source]), { path: "index.html", name: "$special" });
  assert.equal(findFocusedFunction("Fix timeAgo and renderFeed", [source]), null);
  assert.equal(findFocusedFunction("Fix timeAgo", [source, source]), null);
  assert.equal(findFocusedFunction("Fix mytimeAgo", [source]), null);
  assert.equal(findFocusedFunction("Fix the page", [source]), null);
  assert.equal(findFocusedFunction(null, [source]), null);
});

test("diagnostics return fixed codes and never expose error content", () => {
  for (const [message, expected] of [
    ["timed out secret-token", "timeout"],
    ["Local inference failed with HTTP 429 secret-token", "http_429"],
    ["Local inference failed with HTTP 503 secret-token", "http_5xx"],
    ["missing required fields secret-token", "invalid_schema"],
    ["ECONNRESET secret-token", "transport"],
    ["unexpected secret-token", "request_failed"],
  ]) assert.equal(modelFailureCategory(new Error(message)), expected);
  assert.equal(modelFailureCategory("secret-token"), "request_failed");
});
