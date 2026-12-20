import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyExactEdit, editToDiff, generateExactEdit, generateAnchoredEdit } from "../../scripts/local-model-edit.mjs";

test("exact edits reject missing, ambiguous and unchanged text", () => {
  for (const edit of [
    { before: "missing", after: "x" }, { before: "a", after: "x" },
    { before: "aa", after: "aa" },
  ]) assert.throws(() => applyExactEdit("aa aa", edit));
  assert.throws(() => editToDiff("../index.html", "old\n", { before: "old", after: "new" }));
});

test("generated diff applies without changing unrelated lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "fam-edit-test-"));
  try {
    writeFileSync(join(dir, "sample.js"), "first\nold\nlast\n");
    const diff = editToDiff("sample.js", "first\nold\nlast\n", { before: "old", after: "new" });
    const result = spawnSync("git", ["apply", "--check", "-"], { cwd: dir, input: diff, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(diff, /-old\n\+new/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a repeated edit stops and diagnostic reaches the retry", async () => {
  const messages = [];
  const result = await generateExactEdit({
    task: "test", path: "sample.js", source: "old\n", context: "old\n",
    request: async input => {
      messages.push(input);
      return { before: "old", after: "new", root_cause: "test" };
    },
    verify: () => "Independent test failed.",
  });
  assert.equal(result.reason, "repeated_edit");
  assert.equal(messages.length, 2);
  assert.match(messages[1][1].content, /Independent test failed/);
  assert.equal(result.diff, "");
});

test("anchored edits keep the original target and reject ambiguous targets", async () => {
  const options = {
    task: "test", path: "sample.js", source: "  old\n", context: "  old\n", anchor: "  old",
    request: async () => ({ replacement: "new", root_cause: "test" }),
  };
  const result = await generateAnchoredEdit(options);
  assert.equal(result.reason, "passed");
  assert.equal(result.edit.after, "  new");
  await assert.rejects(() => generateAnchoredEdit({ ...options, source: "  old\n  old\n" }));
});
