// Fixed aggregate rows only. Duplicate groups would inflate the Boss report.
const agents = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth", "legal", "integrator", "recruiter"]);
const statuses = new Set(["queued", "claimed", "in_progress", "awaiting_approval", "blocked", "completed", "failed", "cancelled"]);
export function validateStaffMetricRows(rows) {
  if (!Array.isArray(rows) || rows.length > agents.size * statuses.size) return null;
  const seen = new Set(), result = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Object.keys(row).length !== 3 ||
        !agents.has(row.agent_key) || !statuses.has(row.status) ||
        !Number.isSafeInteger(row.count) || row.count < 0 || row.count > 10_000_000) return null;
    const key = row.agent_key + ":" + row.status;
    if (seen.has(key)) return null;
    seen.add(key);
    result.push({ agent_key: row.agent_key, status: row.status, count: row.count });
  }
  return result;
}
