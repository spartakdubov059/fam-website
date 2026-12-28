// Advisory only. Queue categories are not measures of individual performance.
// Input is the validated, scoped operations snapshot, never request text.
const roles = new Set(["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]);
export function buildTeamAdvice(staff) {
  return assess(staff, { completed:"queue_completed_7d", failed:"queue_failed_7d",
    outputCompleted:"completed_7d", outputFailed:"failed_7d", reason:"review_repeated_failures" });
}
export function buildDailyTeamAdvice(staff) {
  return assess(staff, { completed:"completed_24h", failed:"failed_or_blocked_24h",
    outputCompleted:"completed_24h", outputFailed:"failed_or_blocked_24h", reason:"review_repeated_failures_or_blocks" });
}
function assess(staff, fields) {
  const valid = Array.isArray(staff) && staff.length === roles.size &&
    new Set(staff.map(row => row?.role)).size === roles.size &&
    staff.every(row => roles.has(row?.role) &&
      [fields.completed,fields.failed].every(key =>
        Number.isSafeInteger(row[key]) && row[key] >= 0 && row[key] <= 999999999));
  if (!valid) return Object.freeze({ state:"no_data", release_authorized:false, proposals:Object.freeze([]) });
  const observed = staff.filter(row => row[fields.completed] + row[fields.failed] > 0);
  const proposals = observed.filter(row => row[fields.failed] >= 3 &&
      row[fields.failed] / (row[fields.completed] + row[fields.failed]) >= 0.25)
    .sort((a,b) => b[fields.failed] - a[fields.failed] || a.role.localeCompare(b.role))
    .slice(0,3).map(row => Object.freeze({ role:row.role, reason:fields.reason,
      [fields.outputCompleted]:row[fields.completed], [fields.outputFailed]:row[fields.failed],
      recommendation:"Проверить причины повторных отказов и распределение задач перед изменением полномочий." }));
  return Object.freeze({ state:proposals.length ? "confirmed" : observed.length ? "checked_no_signal" : "no_data",
    release_authorized:false, proposals:Object.freeze(proposals) });
}
