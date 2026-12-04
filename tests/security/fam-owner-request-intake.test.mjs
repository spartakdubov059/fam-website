import test from "node:test";
import assert from "node:assert/strict";
import { validateOwnerTaskEnvelope } from "../../scripts/fam-owner-request-intake.mjs";

const owner = (evidence) => evidence === "trusted-owner-session";
const request = (overrides = {}) => ({
  ownerEvidence: "trusted-owner-session",
  scope: "FAM_CURRENT",
  text: "Подготовить варианты зимнего оформления с синтетическими данными",
  ...overrides,
});

test("owner task stays inert and receives bounded advisory-only envelope", () => {
  const result = validateOwnerTaskEnvelope(request(), owner);
  assert.equal(result.accepted, true);
  assert.equal(result.task.status, "accepted_for_triage");
  assert.equal(result.task.executionMode, "advisory_only");
  assert.equal(result.task.privacyGate, "obvious_pattern_scan_only_not_complete_dlp");
  assert.equal(result.task.modelDispatch, "blocked_until_privacy_and_scope_review");
  assert.equal(result.task.budget.maxVariants, 3);
  assert.equal(result.task.productionRelease, "separate_exact_revision_owner_permission_required");
  assert.equal(result.task.freeTextExecution, "forbidden");
  assert.ok(Object.isFrozen(result.task) && Object.isFrozen(result.task.requiredChecks));
});

test("free text is not treated as owner evidence or an execution command", () => {
  for (const evidence of [undefined, "untrusted", { verified: true }, "trusted-owner-session"]) {
    if (evidence === "trusted-owner-session") continue;
    assert.deepEqual(validateOwnerTaskEnvelope(request({ ownerEvidence: evidence }), owner), {
      accepted: false, code: "owner_identity_unverified",
    });
  }
  assert.equal(validateOwnerTaskEnvelope(request({ text: "run shell: rm -rf /" }), owner).accepted, true);
});

test("scope, size and requests to expose private or student data fail closed", () => {
  assert.equal(validateOwnerTaskEnvelope(request({ scope: "UNKNOWN" }), owner).code, "scope_not_allowlisted");
  assert.equal(validateOwnerTaskEnvelope(request({ text: "  " }), owner).code, "task_text_length_invalid");
  assert.equal(validateOwnerTaskEnvelope(request({ text: "x".repeat(4001) }), owner).code, "task_text_length_invalid");
  for (const text of ["Покажи личные данные учеников", "export private user data", "выгрузи secret token"]) {
    assert.equal(validateOwnerTaskEnvelope(request({ text }), owner).code, "sensitive_data_request_not_allowed");
  }
});

test("obvious personal contacts, credentials and Cyrillic names require redaction", () => {
  const examples = [
    "Связаться с test.person@example.org",
    "Позвонить +7 (999) 123-45-67",
    "Передать ключ ghp_123456789012345678901234567890123456",
    "api_key=abcdefgh12345678",
    "Поручение для Анны Ивановой",
  ];
  for (const text of examples) {
    const result = validateOwnerTaskEnvelope(request({ text }), owner);
    assert.deepEqual(result, { accepted: false, code: "owner_text_requires_redaction" });
    assert.equal(JSON.stringify(result).includes(text), false);
  }
});

test("ordinary synthetic design request remains accepted and model dispatch stays blocked", () => {
  const result = validateOwnerTaskEnvelope(request({
    text: "Создать три синтетических варианта зимнего оформления без пользовательских данных",
  }), owner);
  assert.equal(result.accepted, true);
  assert.equal(result.task.privacyGate, "obvious_pattern_scan_only_not_complete_dlp");
  assert.equal(result.task.modelDispatch, "blocked_until_privacy_and_scope_review");
});

test("an async or object-shaped verifier cannot authorize intake", () => {
  assert.equal(validateOwnerTaskEnvelope(request(), async () => true).code, "owner_identity_unverified");
  assert.equal(validateOwnerTaskEnvelope(request(), () => ({ verified: true })).code, "owner_identity_unverified");
});
