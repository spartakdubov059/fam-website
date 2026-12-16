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
  for (const taskKey of ["FAM_RU", "arbitrary text", "__proto__"]) {
    assert.throws(() => buildTaskLegalGuidance({ taskKey, revision }));
  }
  assert.throws(() => buildTaskLegalGuidance({ taskKey: "audit_accessibility", revision: "main" }));
});

test("legal marker never implies legal approval or verified law", async () => {
  const { legalEvidenceMarker } = await import("../../scripts/fam-legal-task-preflight.mjs");
  const pending = buildTaskLegalGuidance({ taskKey: "audit_agent_infrastructure", revision });
  const clean = buildTaskLegalGuidance({ taskKey: "audit_accessibility", revision });
  assert.equal(legalEvidenceMarker(pending), "advisory_review_pending");
  assert.equal(legalEvidenceMarker(clean), "no_trigger_detected_not_legal_approval");
  for (const invalid of [{ ...pending, release_authority: true }, { ...pending, scope: "FAM_RU" },
    { ...pending, source_verification: "verified" }, { ...pending, status: "approved" }]) {
    assert.throws(() => legalEvidenceMarker(invalid));
  }
});

test("owner code requests remain advisory and revision-bound", () => {
  const result = buildTaskLegalGuidance({ taskKey: "owner_code_request", revision });
  assert.equal(result.release_authority, false);
  assert.equal(result.human_review_required, true);
});
