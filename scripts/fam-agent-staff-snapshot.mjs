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
    const partialDataAllowed = key === "development_advisor" && declaredState === "partial_data" && validCount;
    const missingCountAllowed = declaredState === "no_data" && raw?.evidence_count === undefined;
    const countMatchesState = partialDataAllowed || missingCountAllowed || (validCount && (
      declaredState === "confirmed" ? candidateCount > 0 : candidateCount === 0
    ));
    const state = countMatchesState ? declaredState : "no_data";
    const evidenceCount = state === "confirmed" ? candidateCount : 0;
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
    partial_data: "часть источников отсутствует или скрыта",
    no_data: "нет подтверждённых данных",
  };
  return [
    "## Девять сотрудников штаба — подтверждённый срез",
    "Статусы отражают только доступные источники; отсутствие данных не считается успехом или бездействием.",
    ...rows.map((row) => "- **" + row.name + "** — " + stateLabel[row.state] +
      (row.evidence_count ? "; событий: " + row.evidence_count : "") +
      (row.detail ? "; " + row.detail : "")),
  ].join("\n");
}
