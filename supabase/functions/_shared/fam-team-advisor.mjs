// Advisory only. Queue categories are not measures of individual performance.
// Input is the validated, scoped operations snapshot, never request text.
const roles = new Set(["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]);
export function buildTeamAdvice(staff) {
  const valid = Array.isArray(staff) && staff.length === roles.size &&
    new Set(staff.map(row => row?.role)).size === roles.size &&
    staff.every(row => roles.has(row?.role) &&
      ["queue_completed_7d","queue_failed_7d"].every(key =>
        Number.isSafeInteger(row[key]) && row[key] >= 0 && row[key] <= 999999999));
  if (!valid) return Object.freeze({ state:"no_data", release_authorized:false, proposals:Object.freeze([]) });
  const observed = staff.filter(row => row.queue_completed_7d + row.queue_failed_7d > 0);
  const proposals = observed.filter(row => row.queue_failed_7d >= 3 &&
      row.queue_failed_7d / (row.queue_completed_7d + row.queue_failed_7d) >= 0.25)
    .sort((a,b) => b.queue_failed_7d - a.queue_failed_7d || a.role.localeCompare(b.role))
    .slice(0,3).map(row => Object.freeze({ role:row.role, reason:"review_repeated_failures",
      completed_7d:row.queue_completed_7d, failed_7d:row.queue_failed_7d,
      recommendation:"Проверить причины повторных отказов и распределение задач перед изменением полномочий." }));
  return Object.freeze({ state:proposals.length ? "confirmed" : observed.length ? "checked_no_signal" : "no_data",
    release_authorized:false, proposals:Object.freeze(proposals) });
}
