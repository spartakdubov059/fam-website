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
// Catch obvious contact details and credentials before an owner request is
// accepted. This is a conservative input guard, not a complete PII detector.
const EMAIL_VALUE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PHONE_VALUE = /(?<!\d)(?:\+|00)?\d(?:[\s().-]*\d){9,14}(?!\d)/;
const CREDENTIAL_VALUE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/i;
const CREDENTIAL_ASSIGNMENT = /\b(?:api[_ -]?key|access[_ -]?token|password|пароль|секрет|токен)\s*[:=]\s*["']?[A-Za-z0-9_\-+/=]{8,}/iu;
const PERSON_NAME = /(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё]{2,}\s+[А-ЯЁ][а-яё]{2,}(?![А-ЯЁа-яё])/u;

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
  if ([EMAIL_VALUE, PHONE_VALUE, CREDENTIAL_VALUE, CREDENTIAL_ASSIGNMENT, PERSON_NAME].some((pattern) => pattern.test(text))) {
    return reject("owner_text_requires_redaction");
  }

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
      privacyGate: "obvious_pattern_scan_only_not_complete_dlp",
      modelDispatch: "blocked_until_privacy_and_scope_review",
      budget: Object.freeze({ maxVariants: 3, maxRevisionRounds: 3, paidServices: false }),
      requiredChecks: REQUIRED_CHECKS,
      productionRelease: "separate_exact_revision_owner_permission_required",
      studentData: "forbidden",
      freeTextExecution: "forbidden",
    }),
  });
}
