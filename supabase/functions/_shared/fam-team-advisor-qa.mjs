// Independent deterministic checks for advisory claims. No release authority.
const roles = new Set(["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 999999999;
const recommendation = "Проверить причины повторных отказов и распределение задач перед изменением полномочий.";

export function verifyTeamAdvice(staff, advice, window = "weekly") {
  const fail = () => { throw new Error("team_advice_qa_failed"); };
  if (!["weekly","daily"].includes(window) || !exact(advice,["state","release_authorized","proposals"]) ||
      advice.release_authorized !== false || !Array.isArray(advice.proposals)) fail();
  const completed = window === "daily" ? "completed_24h" : "queue_completed_7d";
  const failed = window === "daily" ? "failed_or_blocked_24h" : "queue_failed_7d";
  const outCompleted = window === "daily" ? completed : "completed_7d";
  const outFailed = window === "daily" ? failed : "failed_7d";
  const reason = window === "daily" ? "review_repeated_failures_or_blocks" : "review_repeated_failures";
  const valid = Array.isArray(staff) && staff.length === roles.size &&
    new Set(staff.map(row => row?.role)).size === roles.size &&
    staff.every(row => roles.has(row?.role) && count(row[completed]) && count(row[failed]));
  if (!valid) {
    if (advice.state !== "no_data" || advice.proposals.length) fail();
    return advice;
  }
  const active = staff.some(row => row[completed] + row[failed] > 0);
  const expected = staff.filter(row => row[failed] >= 3 && 4 * row[failed] >= row[completed] + row[failed])
    .sort((a,b) => b[failed] - a[failed] || a.role.localeCompare(b.role)).slice(0,3);
  const state = expected.length ? "confirmed" : active ? "checked_no_signal" : "no_data";
  if (advice.state !== state || advice.proposals.length !== expected.length) fail();
  for (let i=0; i<expected.length; i++) {
    const proposal = advice.proposals[i], row = expected[i];
    if (!exact(proposal,["role","reason",outCompleted,outFailed,"recommendation"]) ||
        proposal.role !== row.role || proposal.reason !== reason || proposal[outCompleted] !== row[completed] ||
        proposal[outFailed] !== row[failed] || proposal.recommendation !== recommendation) fail();
  }
  return advice;
}

// A failed check is distinct from a genuinely empty sample. The caller must
// surface the failure through its existing unverified-result handling.
export function checkedTeamAdvice(staff, advice, window) {
  return verifyTeamAdvice(staff, advice, window);
}
