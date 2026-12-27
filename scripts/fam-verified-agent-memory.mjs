// Fixed vocabulary only. Never accept free text, identifiers or links from the queue.
export const MEMORY_TASKS = Object.freeze([
  "audit_frontend_runtime", "audit_client_resilience", "audit_accessibility",
  "audit_agent_infrastructure", "owner_code_request",
]);
export const MEMORY_OUTCOMES = Object.freeze([
  "qa_passed", "qa_failed", "postmerge_verified",
]);

export function validateVerifiedMemory(rows) {
  if (!Array.isArray(rows) || rows.length > MEMORY_TASKS.length * MEMORY_OUTCOMES.length) {
    throw new Error("Invalid verified memory.");
  }
  const seen = new Set();
  return rows.map((row) => {
    if (!row || Object.keys(row).sort().join(",") !== "outcome,task_count,task_key" ||
        !MEMORY_TASKS.includes(row.task_key) || !MEMORY_OUTCOMES.includes(row.outcome) ||
        !Number.isSafeInteger(row.task_count) || row.task_count < 1 || row.task_count > 10000) {
      throw new Error("Invalid verified memory.");
    }
    const key = row.task_key + ":" + row.outcome;
    if (seen.has(key)) throw new Error("Duplicate verified memory.");
    seen.add(key);
    return { task_key: row.task_key, outcome: row.outcome, task_count: row.task_count };
  });
}

export function renderVerifiedMemory(raw, taskKey) {
  if (!raw) return "";
  const rows = validateVerifiedMemory(JSON.parse(raw)).filter((row) => row.task_key === taskKey);
  if (!rows.length) return "";
  return "История этапов за 30 дней (число разных задач на каждом этапе; этапы могут пересекаться). " +
    "Это статистика, не доказательство исправности текущего кода. " +
    rows.map((row) => row.outcome + "=" + row.task_count).join(", ");
}
