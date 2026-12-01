const STAFF = Object.freeze([
  ["arbiter", "Босс (ARBITER)"],
  ["inspector", "Проверяющий (INSPECTOR)"],
  ["legal", "Юрист (LEGAL)"],
  ["qwen", "Разработчик (Qwen)"],
  ["qa", "Испытатель (QA)"],
  ["integrator", "Связной (INTEGRATOR)"],
  ["recruiter", "Советник штаба (RECRUITER)"],
  ["moderator", "Надзиратель (MODERATOR)"],
  ["development_advisor", "Советник по развитию"],
]);

const VALID_STATES = new Set(["confirmed", "checked_no_signal", "partial_data", "no_data"]);
const MAX_COUNT = 10_000_000;

function safeText(value, limit = 240) {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\r\n\t\u0000-\u001f]/g, " ")
    .trim()
    .slice(0, limit)
    .replace(/[&<>"'|*_~#\[\]()`]/g, (ch) => "&#" + ch.charCodeAt(0) + ";");
}

export function buildStaffSnapshot(signals = {}) {
  return STAFF.map(([key, name]) => {
    const raw = signals[key];
    const declaredState = raw && VALID_STATES.has(raw.state) ? raw.state : "no_data";
    const validCount = Number.isSafeInteger(raw?.evidence_count) && raw.evidence_count >= 0 && raw.evidence_count <= MAX_COUNT;
    const candidateCount = validCount
      ? Math.min(raw.evidence_count, MAX_COUNT)
      : 0;
    const partialDataAllowed = (key === "development_advisor" || key === "qa") &&
      declaredState === "partial_data" && validCount;
    const missingCountAllowed = declaredState === "no_data" && raw?.evidence_count === undefined;
    const countMatchesState = partialDataAllowed || missingCountAllowed || (validCount && (
      declaredState === "confirmed" ? candidateCount > 0 : candidateCount === 0
    ));
    const state = countMatchesState ? declaredState : "no_data";
    const evidenceCount = state === "confirmed" || (key === "qa" && state === "partial_data")
      ? candidateCount : 0;
    const detail = !countMatchesState && raw?.evidence_count !== undefined
      ? "Данные не засчитаны: состояние не подтверждено счётчиком событий."
      : safeText(raw?.detail);
    return Object.freeze({
      key,
      name,
      state,
      evidence_count: evidenceCount,
      detail: detail || (state === "no_data" ? "Подтверждённый источник результатов не подключён." : ""),
    });
  });
}

export function buildInspectorStaffSignal({ warnings = [], sourcesComplete = false } = {}) {
  const evidenceCount = Array.isArray(warnings) ? Math.min(warnings.length, MAX_COUNT) : 0;
  const state = evidenceCount > 0 ? "confirmed" : sourcesComplete ? "checked_no_signal" : "no_data";
  return Object.freeze({
    state,
    evidence_count: evidenceCount,
    detail: evidenceCount > 0
      ? sourcesComplete
        ? "обнаружены подтверждённые предупреждения из доступных контрольных источников"
        : "обнаружены подтверждённые предупреждения, но часть контрольных источников недоступна"
      : sourcesComplete
        ? "все обязательные контрольные источники доступны; предупреждений нет"
        : "проверка неполная: часть обязательных контрольных источников недоступна",
  });
}

export function buildCoderStaffSignals(metrics = {}, sourceComplete = false) {
  const validCount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT;
  const runsValid = validCount(metrics.runs);
  const generatedValid = validCount(metrics.model_generated);
  const qaPassedValid = validCount(metrics.qa_passed);
  const qaFailedValid = validCount(metrics.qa_failed);
  const qaUnconfirmedValid = validCount(metrics.qa_unconfirmed);
  const modelResultUnconfirmedValid = validCount(metrics.model_result_unconfirmed);
  const runs = runsValid ? metrics.runs : 0;
  const generated = generatedValid ? metrics.model_generated : 0;
  const qaPassed = qaPassedValid ? metrics.qa_passed : 0;
  const qaFailed = qaFailedValid ? metrics.qa_failed : 0;
  const qaUnconfirmed = qaUnconfirmedValid ? metrics.qa_unconfirmed : 0;
  const modelResultUnconfirmed = modelResultUnconfirmedValid ? metrics.model_result_unconfirmed : 0;
  const completeSource = sourceComplete === true;
  const qwen = {
    state: !completeSource || !runsValid ? "no_data" : runs > 0 ? "confirmed" : "checked_no_signal",
    evidence_count: completeSource && runsValid ? runs : 0,
    detail: !completeSource || !runsValid
      ? "список запусков Qwen загружен не полностью"
      : runs > 0
        ? "запусков: " + runs + ", patch сгенерирован: " + generated
        : "в полной выборке запусков нет",
  };
  const qaCountsConsistent = generatedValid && qaPassedValid && qaFailedValid && qaUnconfirmedValid &&
    qaPassed + qaFailed + qaUnconfirmed === generated;
  const qaSourceConsistent = modelResultUnconfirmedValid && modelResultUnconfirmed <= runs;
  const qaComplete = completeSource && runsValid && qaCountsConsistent && qaSourceConsistent;
  const qaEvaluated = qaPassed + qaFailed;
  const qa = {
    state: !qaComplete || !qaCountsConsistent ? "no_data"
      : modelResultUnconfirmed > 0 || qaUnconfirmed > 0 ? "partial_data"
        : qaEvaluated > 0 ? "confirmed" : "checked_no_signal",
    evidence_count: qaComplete && qaCountsConsistent ? qaEvaluated : 0,
    detail: !completeSource || !runsValid
      ? "список запусков неполный; результат независимой QA не подтверждён"
      : !qaPassedValid || !qaFailedValid || !qaUnconfirmedValid || !qaCountsConsistent || !qaSourceConsistent
        ? "счётчики генерации и QA не прошли проверку согласованности"
        : modelResultUnconfirmed > 0
          ? "результат модели не подтверждён для запусков: " + modelResultUnconfirmed + "; оценка QA неполная"
          : qaUnconfirmed > 0
            ? "QA пройдена для " + qaPassed + " patch, завершилась ошибкой для " + qaFailed +
              ", ожидает результата для " + qaUnconfirmed
            : qaFailed > 0
              ? "QA пройдена для " + qaPassed + " patch и отклонила " + qaFailed
              : qaPassed > 0
                ? "независимая QA пройдена для " + qaPassed + " patch"
                : "в полной выборке нет patch, требующих независимой QA",
  };
  return Object.freeze({ qwen: Object.freeze(qwen), qa: Object.freeze(qa) });
}

export function areInspectorSourcesComplete({
  pullEvidenceComplete = false,
  deploymentAuditAvailable = false,
  queueLink = "not_configured",
  coderRunsComplete = false,
} = {}) {
  return pullEvidenceComplete === true && deploymentAuditAvailable === true &&
    queueLink === "connected" && coderRunsComplete === true;
}

export function renderStaffSnapshot(signals = {}) {
  const rows = buildStaffSnapshot(signals);
  const stateLabel = {
    confirmed: "есть подтверждённые события",
    checked_no_signal: "проверен, новых сигналов нет",
    partial_data: "срез неполный или остаются незавершённые результаты",
    no_data: "нет подтверждённых данных",
  };
  return [
    "## Девять сотрудников штаба — подтверждённый срез",
    "Статусы отражают только доступные источники; отсутствие данных не считается успехом или бездействием.",
    ...rows.map((row) => "- **" + row.name + "** — " + stateLabel[row.state] +
      (row.evidence_count ? "; " + (row.key === "qa" ? "проверок с итогом: " : "событий: ") + row.evidence_count : "") +
      (row.detail ? "; " + row.detail : "")),
  ].join("\n");
}
