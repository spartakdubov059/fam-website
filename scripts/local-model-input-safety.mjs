// Best-effort detection of high-confidence sensitive literals. This is not a
// complete DLP system. Keep private datasets out of the model workspace.
const SENSITIVE = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /(?<!\d)(?:\+|00)?\d(?:[ \t().-]*\d){9,14}(?!\d)/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|AKIA[A-Z0-9]{16})\b/,
  /\b(?:api[_ -]?key|access[_ -]?token|password|secret|token|пароль|токен)["']?[ \t]*[:=][ \t]*["'][^"'\n]{12,}["']/iu,
  /https?:\/\/[^\s/:@]+:[^\s/@]+@/i,
  /(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё]{2,}[ \t]+[А-ЯЁ][а-яё]{2,}(?![А-ЯЁа-яё])/u,
  /\b(?:0?[1-9]|[12]\d|3[01])[./-](?:0?[1-9]|1[0-2])[./-](?:19|20)\d{2}\b/,
];
const PRIVATE_KEY_START = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/;
const PRIVATE_KEY_END = /-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/;

const normalizeScan = value => value.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "");

// Preserve line numbers for evidence checked against the original file.
export function redactModelSource(source) {
  if (typeof source !== "string") throw new Error("invalid_model_source");
  let inKey = false;
  return source.split("\n").map(line => {
    const scan = normalizeScan(line);
    if (PRIVATE_KEY_START.test(scan)) inKey = true;
    const redact = inKey || SENSITIVE.some(pattern => pattern.test(scan));
    if (PRIVATE_KEY_END.test(scan)) inKey = false;
    return redact ? "[REDACTED: sensitive line]" : line;
  }).join("\n");
}

// Reject rather than send unreviewed content at the inference boundary.
export function assertSafeModelMessages(messages) {
  if (!Array.isArray(messages) || messages.some(message =>
    typeof message?.content !== "string" || PRIVATE_KEY_START.test(normalizeScan(message.content)) ||
    SENSITIVE.some(pattern => pattern.test(normalizeScan(message.content))))) {
    throw new Error("model_input_privacy_review_required");
  }
}
