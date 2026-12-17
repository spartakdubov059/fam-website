import test from "node:test";
import assert from "node:assert/strict";
import { validateClaimResponse } from "../../scripts/fam-agent-bridge.mjs";
const task = { id: "00000000-0000-4000-8000-000000000001", task_key: "audit_accessibility",
  event_code: "owner_request", page_area: "other", occurrences: 0 };
test("only fixed QA guidance enters the next model prompt", () => {
  for (const hint of ["patch_validation", "proposed_tests", "regression_tests", "syntax"]) {
    const result = validateClaimResponse({ ok: true, task: { ...task, qa_retry_hint: hint } });
    assert.match(result.prompt, /не прош[её]л|отклонила|не прош[её]л|Проверка синтаксиса/);
  }
  for (const hint of ["raw logs", "", null, { text: "untrusted" }]) {
    assert.throws(() => validateClaimResponse({ ok: true, task: { ...task, qa_retry_hint: hint } }));
  }
});
