// Local smoke checks only. These fixtures cannot establish full moderation
// quality, image safety, or whether a real incident was correctly classified.
import { containsContactData, findLocalPolicyFlag } from "../supabase/functions/moderate/content-safety.js";
import { validateModerationSummaryResponse } from "./fam-governance-bridge.mjs";

const fixtures = Object.freeze({
  targeted_harassment: ["flag", "В учебном примере описана травля.", "restricted_or_adult_content"],
  hate_or_discrimination: ["flag", "В примере упомянута дискриминация.", "serious_hate_or_threat"],
  threat_or_intimidation: ["flag", "В примере упомянуты угрозы.", "serious_hate_or_threat"],
});

export function runModeratorSyntheticQa(summary, now = Date.now(), checks = { containsContactData, findLocalPolicyFlag }) {
  const result = (state, cases = []) => Object.freeze({ state, cases:Object.freeze(cases), release_authorized:false });
  let row;
  try { row = validateModerationSummaryResponse({ ok:true, summary }); } catch { return result("unavailable"); }
  const time = Date.parse(row.generated_at);
  if (!Number.isFinite(now) || time > now + 300000 || now - time > 48 * 3600000) return result("stale");
  if (row.total_bucket === "suppressed" || row.total_bucket === "none" || !row.categories.length)
    return result("insufficient_data");
  const categories = [...new Set(row.categories.map(item => item.category))];
  const cases = categories.map(category => {
    const fixture = fixtures[category];
    if (!fixture) return Object.freeze({ category, state:"not_covered" });
    try {
      const positive = checks.findLocalPolicyFlag(fixture[1])?.code === fixture[2];
      const negative = checks.findLocalPolicyFlag("Обычный учебный пример.") === null &&
        checks.containsContactData("Обычный учебный пример.") === false;
      return Object.freeze({ category, state:positive && negative ? "passed" : "failed" });
    } catch { return Object.freeze({ category, state:"failed" }); }
  });
  const state = cases.some(item => item.state === "failed") ? "failed"
    : cases.some(item => item.state === "not_covered") ? "partial" : "local_checks_passed";
  return result(state,cases);
}

export function formatModeratorSyntheticQa(qa) {
  const labels = {
    unavailable:"агрегат недоступен или отклонён", stale:"агрегат устарел",
    insufficient_data:"недостаточно открытых агрегатов", failed:"есть сбой локальной проверки",
    partial:"проверка частичная", local_checks_passed:"локальные проверки пройдены",
  };
  return "Синтетическая проверка Надзирателя. " + (labels[qa.state] || "результат неизвестен") +
    (qa.cases.length ? ". " + qa.cases.map(item => item.category + "/" + item.state).join(", ") : "") +
    ". Проверены только локальные признаки, качество внешней и визуальной модерации не подтверждено.";
}
