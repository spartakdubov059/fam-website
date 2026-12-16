const PRIVATE_TASK_OUTPUT_PATTERNS = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /(?<!\d)(?:\+|00)?\d(?:[\s().-]*\d){9,14}(?!\d)/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sb_secret_[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/i,
  /(?<![А-ЯЁа-яё])[А-ЯЁ][а-яё]{2,}\s+[А-ЯЁ][а-яё]{2,}(?![А-ЯЁа-яё])/u,
  /\b(?:0?[1-9]|[12][0-9]|3[01])[./-](?:0?[1-9]|1[0-2])[./-](?:19|20)\d{2}\b/,
  /(?:^|[^\p{L}\p{N}])(?:ученик(?:а|у|ом|е)?|учениц(?:а|ы|е|у|ей)|школьник(?:а|у|ом|е)?|школьниц(?:а|ы|е|у|ей)|класс(?:а|е|у|ом)?|учится в)\s+(?:[1-9]|10|11)\s*[-а-яё]?\s*[а-яё]?(?![\p{L}\p{N}])/iu,
];

/** Heuristic output guard only; it is not complete DLP or a substitute for QA. */
export function containsPrivateTaskOutput(value) {
  if (typeof value !== "string") return true;
  return PRIVATE_TASK_OUTPUT_PATTERNS.some((pattern) => pattern.test(value));
}
