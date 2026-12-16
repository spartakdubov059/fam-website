import test from "node:test";
import assert from "node:assert/strict";
import { buildTaskLegalGuidance } from "../../scripts/fam-legal-task-preflight.mjs";

const revision = "a".repeat(40);

test("legal preflight is scoped, advisory and never claims verified law", () => {
  const result = buildTaskLegalGuidance({ taskKey: "audit_agent_infrastructure", revision });
  assert.equal(result.scope, "FAM_CURRENT");
  assert.equal(result.revision, revision);
  assert.equal(result.release_authority, false);
  assert.equal(result.human_review_required, true);
  assert.equal(result.source_verification, "not_performed");
  assert.deepEqual(result.risk_categories, ["access_control", "external_processing"]);
  assert.ok(result.qa_acceptance_checks.length > 0);
});

test("unknown task identifiers and invalid revisions fail closed", () => {
  for (const taskKey of ["FAM_RU", "owner_code_request", "arbitrary text", "__proto__"]) {
    assert.throws(() => buildTaskLegalGuidance({ taskKey, revision }));
  }
  assert.throws(() => buildTaskLegalGuidance({ taskKey: "audit_accessibility", revision: "main" }));
});
