const MAX_TEXT_LENGTH = 4000;
const ALLOWED_SCOPES = new Set(["FAM_CURRENT", "FAM_RU"]);
const EMAIL_VALUE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PHONE_VALUE = /(?<!\d)(?:\+|00)?\d(?:[\s().-]*\d){9,14}(?!\d)/;
const CREDENTIAL_VALUE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/i;
const CREDENTIAL_ASSIGNMENT = /\b(?:api[_ -]?key|access[_ -]?token|password|пароль|секрет|токен)\s*[:=]\s*["']?[A-Za-z0-9_\-+/=]{8,}/iu;
const PERSON_NAME = /(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё]{2,}\s+[А-ЯЁ][а-яё]{2,}(?![А-ЯЁа-яё])/u;
const SENSITIVE_INTENT = /(?:read|export|dump|просмотр|выгруз|покажи).{0,80}(?:student|ученик|пользователь|private|секрет|token|secret|личн)/iu;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const reject = (code) => Object.freeze({ accepted: false, code });

export function validateOwnerTaskRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return reject("invalid_request");
  if (Object.keys(input).length !== 3 || !["request_text", "scope", "idempotency_key"].every((key) => key in input)) {
    return reject("invalid_request_shape");
  }
  if (typeof input.request_text !== "string") return reject("task_text_length_invalid");
  const text = input.request_text.trim();
  if (text.length < 10 || text.length > MAX_TEXT_LENGTH) return reject("task_text_length_invalid");
  if (!ALLOWED_SCOPES.has(input.scope)) return reject("scope_not_allowlisted");
  if (!UUID_V4.test(input.idempotency_key)) return reject("idempotency_key_invalid");
  if (SENSITIVE_INTENT.test(text)) return reject("sensitive_data_request_not_allowed");
  if ([EMAIL_VALUE, PHONE_VALUE, CREDENTIAL_VALUE, CREDENTIAL_ASSIGNMENT, PERSON_NAME].some((pattern) => pattern.test(text))) {
    return reject("owner_text_requires_redaction");
  }
  return Object.freeze({
    accepted: true,
    request: Object.freeze({ request_text: text, scope: input.scope, idempotency_key: input.idempotency_key }),
    privacyGate: "pattern_scan_only_not_complete_dlp",
    modelDispatch: "forbidden_until_separate_boss_triage_and_privacy_gate",
  });
}
