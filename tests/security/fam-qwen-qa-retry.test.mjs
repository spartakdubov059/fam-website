import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("scope, CSP and legal failures require review and cannot trigger a model retry", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const classification = workflow.match(/^      qa_failure_code: (.+)$/m)?.[1];
  assert.ok(classification);
  assert.match(classification, /steps\.safety\.outcome == 'failure' \|\| steps\.csp\.outcome == 'failure' \|\| steps\.legal_review\.outcome == 'failure'\) && 'review_required'/);
  assert.match(workflow, /if: needs\.verify\.result == 'failure' && contains\(fromJSON\('\["proposed_tests","regression_tests","syntax"\]'\), needs\.verify\.outputs\.qa_failure_code\)/);
  assert.throws(() => validateClaimResponse({ ok: true, task: { ...task, qa_retry_hint: "review_required" } }));
});
