// Bounded intake contract for owner natural-language tasks (issue #216).
// This validates a trusted envelope; it does not authenticate callers, enqueue,
// execute free text as code, grant authority, write state, or publish anything.
const MAX_TEXT_LENGTH = 4000;
const ALLOWED_SCOPES = new Set(["FAM_CURRENT", "FAM_RU", "SHARED"]);
const REQUIRED_CHECKS = Object.freeze([
  "synthetic_data_only",
  "independent_qa",
  "owner_review_before_release",
]);
const FORBIDDEN_INTENT = /(?:read|export|dump|просмотр|выгруз|покажи).{0,80}(?:student|ученик|пользователь|private|секрет|token|secret|личн)/iu;

function reject(code) {
  return Object.freeze({ accepted: false, code });
}

export function validateOwnerTaskEnvelope(input, verifyOwner) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return reject("invalid_envelope");
  if (typeof verifyOwner !== "function" || verifyOwner(input.ownerEvidence) !== true)
    return reject("owner_identity_unverified");

  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text || text.length > MAX_TEXT_LENGTH) return reject("task_text_length_invalid");
  if (!ALLOWED_SCOPES.has(input.scope)) return reject("scope_not_allowlisted");
  if (FORBIDDEN_INTENT.test(text)) return reject("sensitive_data_request_not_allowed");

  // Keep the natural-language content as inert data. No shell, SQL, workflow,
  // or role authority is derived from its contents.
  return Object.freeze({
    accepted: true,
    task: Object.freeze({
      text,
      scope: input.scope,
      requestedBy: "owner",
      status: "accepted_for_triage",
      executionMode: "advisory_only",
      // This contract does not inspect/redact personal data. Never forward the
      // raw owner text to a model until a separate privacy gate approves it.
      modelDispatch: "blocked_until_privacy_and_scope_review",
      budget: Object.freeze({ maxVariants: 3, maxRevisionRounds: 3, paidServices: false }),
      requiredChecks: REQUIRED_CHECKS,
      productionRelease: "separate_exact_revision_owner_permission_required",
      studentData: "forbidden",
      freeTextExecution: "forbidden",
    }),
  });
}
