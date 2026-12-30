// PostgREST bigint counts are JSON numbers within the bounded reporting range.
// Never coerce null, strings or booleans to zero.
const roles = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth"]);
export function validateDeadlineRows(rows) {
  if (!Array.isArray(rows) || rows.length > roles.size) return null;
  const seen = new Set(), result = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Object.keys(row).length !== 3 ||
        !roles.has(row.agent_key) || seen.has(row.agent_key) ||
        !Number.isSafeInteger(row.overdue_queued) || row.overdue_queued < 0 || row.overdue_queued > 10_000_000 ||
        !Number.isSafeInteger(row.expired_leases) || row.expired_leases < 0 || row.expired_leases > 10_000_000) return null;
    seen.add(row.agent_key);
    result.push({ agent_key: row.agent_key, overdue_queued: row.overdue_queued, expired_leases: row.expired_leases });
  }
  return result;
}
