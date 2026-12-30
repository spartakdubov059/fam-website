import { canonicalOwnerCodeRequest } from "./owner-code-templates.mjs";

// Match the entire instruction to a reviewed command. Never forward the
// original text to the queue, a model, logs, or the response.
const phrases = Object.freeze({
  audit_accessibility: [
    "провести аудит доступности интерфейса", "проверь доступность интерфейса",
    "проверь доступен ли сайт", "проверь доступность сайта",
  ],
  audit_client_resilience: [
    "провести аудит устойчивости загрузки объявлений", "проверь загрузку объявлений",
    "проверь как загружаются объявления", "проверь устойчивость загрузки объявлений",
  ],
  audit_frontend_runtime: [
    "провести аудит клиентских ошибок javascript", "проверь клиентские ошибки javascript",
    "проверь ошибки javascript в браузере", "проверь клиентские ошибки сайта",
  ],
  assess_team: ["оцени эффективность сотрудников штаба", "оцени работу команды", "проанализируй работу сотрудников штаба"],
  review_legal_scope: ["проверь юридический регламент", "проведи юридическую проверку регламента"],
  inspect_staff_status: ["покажи состояние штаба", "проверь состояние команды", "покажи сводку по штабу"],
});
const codeCommands = new Map([
  ["Создай зимний вариант оформления главной страницы", "winter_home"],
  ["Добавь кнопку обратной связи на страницу проекта", "add_feedback_button"],
  ["Исправь отображение блока объявлений на сайте", "fix_announcements_display"],
]);

export function resolveOwnerInstruction(value) {
  if (typeof value !== "string" || value.length > 200 || /[\r\n;]/u.test(value)) return null;
  const text = value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ")
    .replace(/[.!?]$/u, "").replace(/,? пожалуйста$/u, "")
    .replace(/^пожалуйста,? /u, "").replace(/^(?:можешь|прошу|нужно|надо) /u, "")
    .replace(/^(проверить|оценить|показать|проанализировать|провести) /u, (_, verb) =>
      ({проверить:"проверь", оценить:"оцени", показать:"покажи", проанализировать:"проанализируй", провести:"провести"})[verb] + " ");
  for (const [command, options] of Object.entries(phrases)) {
    if (options.includes(text)) return command;
  }
  return codeCommands.get(canonicalOwnerCodeRequest(value)) ?? null;
}
