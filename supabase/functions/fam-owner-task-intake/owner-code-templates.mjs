// Fixed phrases only. SQL independently canonicalizes before queuing work.
const PHRASES = Object.freeze({
  winter_home: [
    "создай зимний вариант оформления главной страницы",
    "сделай зимнее оформление главной страницы",
    "сделать зимнее оформление главной страницы",
  ],
  feedback_button: [
    "добавь кнопку обратной связи на страницу проекта",
    "добавить кнопку обратной связи на страницу проекта",
    "добавь на страницу проекта кнопку обратной связи",
    "добавить на страницу проекта кнопку обратной связи",
    "сделай кнопку обратной связи на странице проекта",
    "добавь кнопку обратной связи на страницу сайта",
  ],
  announcements_display: [
    "исправь отображение блока объявлений на сайте",
    "исправить отображение блока объявлений на сайте",
    "поправь отображение блока объявлений на сайте",
    "исправь показ блока объявлений на сайте",
    "исправить показ блока объявлений на сайте",
    "проверь и исправь отображение блока объявлений на сайте",
  ],
});
const CANONICAL = Object.freeze({
  winter_home: "Создай зимний вариант оформления главной страницы",
  feedback_button: "Добавь кнопку обратной связи на страницу проекта",
  announcements_display: "Исправь отображение блока объявлений на сайте",
});
const VERBS = Object.freeze({
  "создать": "создай", "сделать": "сделай", "добавить": "добавь", "исправить": "исправь",
  "поправить": "поправь", "проверить": "проверь",
});

// Remove only a bounded set of polite wrappers. The entire remaining phrase
// must still match a reviewed template; extra instructions are never retained.
function normalizeOwnerPhrase(value) {
  return value.trim().toLowerCase().replace(/\s+/gu, " ")
    .replace(/[.!?]$/u, "").replace(/,? пожалуйста$/u, "")
    .replace(/^пожалуйста,? /u, "")
    .replace(/^(?:ты можешь|можешь|можете|прошу|нужно|надо|попробуй) /u, "")
    .replace(/^([а-яё]+)(?= )/u, verb => Object.hasOwn(VERBS, verb) ? VERBS[verb] : verb)
    .replace(/^проверь и исправить /u, "проверь и исправь ").trim();
}
export function canonicalOwnerCodeRequest(value) {
  if (typeof value !== "string" || value.length > 1600) return null;
  const normalized = normalizeOwnerPhrase(value);
  for (const [key, phrases] of Object.entries(PHRASES)) {
    if (phrases.includes(normalized)) return CANONICAL[key];
  }
  return null;
}

// The bridge accepts canonical database output only, never a free-text request.
export function ownerTemplateForCanonical(value) {
  if (typeof value !== "string") return null;
  for (const [key, canonical] of Object.entries(CANONICAL)) {
    if (canonical.toLowerCase() === value.toLowerCase()) return key;
  }
  return null;
}
