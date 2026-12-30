import test from "node:test";
import assert from "node:assert/strict";
import { validateVerifiedMemory, renderVerifiedMemory } from "../../scripts/fam-verified-agent-memory.mjs";

const row = { task_key: "audit_accessibility", outcome: "qa_passed", task_count: 2 };
test("memory admits only fixed categories and bounded integer counts", () => {
  assert.deepEqual(validateVerifiedMemory([row]), [row]);
  for (const bad of [[row, row], [{...row, text: "private"}], [{...row, task_key: "arbitrary"}],
    [{...row, outcome: "merged"}], [{...row, task_count: -1}], [{...row, task_count: "2"}]]) {
    assert.throws(() => validateVerifiedMemory(bad));
  }
});
test("memory selects the current task and never claims verification of current code", () => {
  const raw = JSON.stringify([row]);
  assert.equal(renderVerifiedMemory(raw, "owner_code_request"), "");
  assert.match(renderVerifiedMemory(raw, row.task_key), /не доказательство/);
  assert.throws(() => renderVerifiedMemory('{"text":"private"}', row.task_key));
});
