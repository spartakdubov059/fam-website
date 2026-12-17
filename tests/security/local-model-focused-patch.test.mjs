import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { locateFocusedFunction, buildFocusedFunctionPatch } from "../../scripts/local-model-focused-patch.mjs";

const source = "before\n  function value(n) {\n    return n/60;\n  }\nafter\n";
const replacement = "  function value(n) {\n    return n === 0 ? 0 : n/60;\n  }";

test("focused patch is line bounded and preserves original coordinates", () => {
  const range = locateFocusedFunction(source, "value");
  assert.equal(range.start, 1);
  assert.equal(range.end, 3);
  const patch = buildFocusedFunctionPatch("index.html", source, "value", replacement);
  assert.match(patch, /^diff --git a\/index.html b\/index.html\n--- a\/index.html\n\+\+\+ b\/index.html\n@@ -1,5 \+1,5 @@/);
  assert.match(patch, /\+    return n === 0/);
});

test("rejects ambiguous, escaped, unsupported and malformed replacements", () => {
  assert.equal(locateFocusedFunction(source + source, "value"), null);
  for (const value of [
    "", "function other() {}", "  function value(n) {\n  } ); evil(); (function x() {\n  }",
    "  function value(n) {\n    return `x`;\n  }",
    "  function value(n) {\n    return '</script>';\n  }",
    "  function value(n) {\n    return (\n  }",
  ]) assert.equal(buildFocusedFunctionPatch("index.html", source, "value", value), "");
  assert.equal(buildFocusedFunctionPatch("../index.html", source, "value", replacement), "");
});

test("generated hunk applies to the actual tracked source without editing it", () => {
  const html = readFileSync("index.html", "utf8");
  const range = locateFocusedFunction(html, "timeAgo");
  assert.ok(range);
  const patch = buildFocusedFunctionPatch("index.html", html, "timeAgo", range.body.replace("if (!isoOrMs)", "if (isoOrMs == null || isoOrMs === '')"));
  assert.ok(patch);
  const check = spawnSync("git", ["apply", "--check", "-"], { input: patch, encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("unchanged replacements do not create a patch", () => {
  const range = locateFocusedFunction(source, "value");
  assert.equal(buildFocusedFunctionPatch("index.html", source, "value", range.body), "");
});

test("rejects patches outside the permitted source paths", () => {
  for (const path of [".github/workflows/test.yml", "js/../private.mjs", "tests/example.mjs"]) {
    assert.equal(buildFocusedFunctionPatch(path, source, "value", replacement), "");
  }
});

test("exact edits are unique, bounded and cannot escape the function", async () => {
  const { buildFocusedEditPatch } = await import("../../scripts/local-model-focused-patch.mjs");
  const edit = buildFocusedEditPatch("index.html", source, "value", "return n/60;", "return n === 0 ? 0 : n/60;");
  assert.ok(edit?.patch);
  assert.equal(edit.evidence, "index.html:3: return n/60;");
  assert.match(edit.patch, /^diff --git a\/index.html b\/index.html/);
  assert.equal(buildFocusedEditPatch("index.html", source, "value", "missing text", "replacement"), null);
  assert.equal(buildFocusedEditPatch("index.html", source, "value", "return n/60;", "}; evil(); function x() {"), null);
  assert.equal(buildFocusedEditPatch("index.html", source, "value", "return n/60;", "x".repeat(601)), null);
  const repeated = "function value(n) {\n  const a = 1;\n  const a = 1;\n}\n";
  assert.equal(buildFocusedEditPatch("index.html", repeated, "value", "const a = 1;", "const b = 2;"), null);
});

test("focused edit recovery distinguishes invalid proposals from deliberate declines", async () => {
  const { evaluateFocusedEdit } = await import("../../scripts/local-model-focused-patch.mjs");
  assert.equal(evaluateFocusedEdit("index.html", source, "value", { old_text: "", new_text: "" }).state, "declined");
  for (const response of [
    { old_text: "not in source", new_text: "replacement" },
    { old_text: "return n/60;", new_text: "}; evil(); function x() {" },
    { old_text: null, new_text: "replacement" },
  ]) assert.equal(evaluateFocusedEdit("index.html", source, "value", response).state, "invalid");
  assert.equal(evaluateFocusedEdit("index.html", source, "value", { old_text: "return n/60;", new_text: "" }).state, "ready");
  const ready = evaluateFocusedEdit("index.html", source, "value", {
    old_text: "return n/60;", new_text: "return n === 0 ? 0 : n/60;",
  });
  assert.equal(ready.state, "ready");
  assert.ok(ready.edit.patch);
  assert.equal(ready.edit.evidence, "index.html:3: return n/60;");
});


test("whole-function fallback stays within the named function", async () => {
  const { evaluateFocusedFunction } = await import("../../scripts/local-model-focused-patch.mjs");
  const ready = evaluateFocusedFunction("index.html", source, "value", { replacement_function: replacement });
  assert.equal(ready.state, "ready");
  assert.equal(ready.edit.evidence, "index.html:2: function value(n) {");
  assert.equal(evaluateFocusedFunction("index.html", source, "value", { replacement_function: "" }).state, "declined");
  for (const replacement_function of ["function other() { return 0; }", "function value(n) { } evil();", "x".repeat(12001)]) {
    assert.equal(evaluateFocusedFunction("index.html", source, "value", { replacement_function }).state, "invalid");
  }
});
