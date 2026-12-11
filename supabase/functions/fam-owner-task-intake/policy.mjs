const MAX_TEXT_LENGTH = 4000;
const ALLOWED_SCOPES = new Set(["FAM_CURRENT"]);
const EMAIL_VALUE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PHONE_VALUE = /(?<!\d)(?:\+|00)?\d(?:[\s().-]*\d){9,14}(?!\d)/;
const CREDENTIAL_VALUE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/i;
const CREDENTIAL_ASSIGNMENT = /\b(?:api[_ -]?key|access[_ -]?token|password|пароль|секрет|токен)\s*[:=]\s*["']?[A-Za-z0-9_\-+/=]{8,}/iu;
const PERSON_NAME = /(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё]{2,}\s+[А-ЯЁ][а-яё]{2,}(?![А-ЯЁа-яё])/u;
const LATIN_PERSON_NAME = /\b[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b/u;
const LATIN_NAME_WITH_AGE = /\b[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b.{0,32}\b(?:1[0-7]|[0-9])\s*(?:лет|years?\s+old)(?!\p{L})|\b(?:1[0-7]|[0-9])\s*(?:лет|years?\s+old)(?!\p{L}).{0,32}\b[A-Z][a-z]{2,}\s+[A-Z][a-z]{2,}\b/iu;
const BIRTH_DATE = /\b(?:0?[1-9]|[12][0-9]|3[01])[./-](?:0?[1-9]|1[0-2])[./-](?:19|20)\d{2}\b/;
const SCHOOL_CLASS = /(?:^|[^\p{L}\p{N}])(?:ученик(?:а|у|ом|е)?|учениц(?:а|ы|е|у|ей)|школьник(?:а|у|ом|е)?|школьниц(?:а|ы|е|у|ей)|класс(?:а|е|у|ом)?|учится в)\s+(?:[1-9]|10|11)\s*[-а-яё]?\s*[а-яё]?(?![\p{L}\p{N}])/iu;
const SENSITIVE_INTENT = /(?:read|export|dump|list|show|view|просмотр|выгруз|покаж|список|получ|прочит|экспорт|собер|контакт|данн).{0,120}(?:student|учащ|ученик|школьник|школьниц|реб[её]нок|дет(?:и|ей|ям|ьми)?|пользователь|private|секрет|token|secret|личн|contact\s+details)|(?:student|учащ|ученик|школьник|школьниц|реб[её]нок|дет(?:и|ей|ям|ьми)?|пользователь|private|секрет|token|secret|личн|contact\s+details).{0,120}(?:read|export|dump|list|show|view|просмотр|выгруз|покаж|список|получ|прочит|экспорт|собер|контакт|данн)/iu;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const reject = (code) => Object.freeze({ accepted: false, code });

export function validateOwnerTaskRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return reject("invalid_request");
  if ((Object.keys(input).length !== 3 && Object.keys(input).length !== 4) ||
      !["request_text", "scope", "idempotency_key"].every((key) => key in input) ||
      Object.keys(input).some((key) => !["request_text", "scope", "idempotency_key", "privacy_confirmed"].includes(key))) {
    return reject("invalid_request_shape");
  }
  if (Object.hasOwn(input, "privacy_confirmed") && input.privacy_confirmed !== true) return reject("privacy_confirmation_required");
  if (typeof input.request_text !== "string") return reject("task_text_length_invalid");
  const text = input.request_text.trim();
  // Scan a normalized copy so invisible separators and compatibility forms do
  // not trivially bypass the guard. The original text remains the submitted text.
  const scanText = text.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/gu, " ");
  if (text.length < 10 || text.length > MAX_TEXT_LENGTH) return reject("task_text_length_invalid");
  if (!ALLOWED_SCOPES.has(input.scope)) return reject("scope_not_allowlisted");
  if (!UUID_V4.test(input.idempotency_key)) return reject("idempotency_key_invalid");
  if (SENSITIVE_INTENT.test(scanText)) return reject("sensitive_data_request_not_allowed");
  if ([EMAIL_VALUE, PHONE_VALUE, CREDENTIAL_VALUE, CREDENTIAL_ASSIGNMENT, PERSON_NAME, LATIN_PERSON_NAME, LATIN_NAME_WITH_AGE, BIRTH_DATE, SCHOOL_CLASS].some((pattern) => pattern.test(scanText))) {
    return reject("owner_text_requires_redaction");
  }
  return Object.freeze({
    accepted: true,
    request: Object.freeze({ request_text: text, scope: input.scope, idempotency_key: input.idempotency_key }),
    privacyGate: "owner_attestation_and_pattern_scan_only_not_complete_dlp",
    modelDispatch: "forbidden_until_separate_boss_triage_and_privacy_gate",
  });
}
