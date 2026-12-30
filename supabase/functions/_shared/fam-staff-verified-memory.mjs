// Fixed aggregate history only. Stage counts may overlap; never sum them into
// a success rate. Recommendations cannot authorize execution or release.
const tasks = new Set(["audit_frontend_runtime","audit_client_resilience","audit_accessibility",
  "audit_agent_infrastructure","owner_code_request"]);
const outcomes = new Set(["qa_passed","qa_failed","postmerge_verified"]);
const exact = (v, keys) => v && typeof v==="object" && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
export function projectStaffVerifiedMemory(v) {
  if (!exact(v,["version","role","state","window_days","observed_at","entries"]) ||
      v.version!==1 || v.role!=="technical" || !["observed","unavailable"].includes(v.state) ||
      v.window_days!==30 || typeof v.observed_at!=="string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(v.observed_at) ||
      !Number.isFinite(Date.parse(v.observed_at)) || !Array.isArray(v.entries) || v.entries.length>15 ||
      (v.state==="unavailable" && v.entries.length!==0)) return null;
  const seen=new Set(), entries=[];
  for (const row of v.entries) {
    if (!exact(row,["task_key","outcome","task_count"]) || !tasks.has(row.task_key) ||
        !outcomes.has(row.outcome) || !Number.isSafeInteger(row.task_count) ||
        row.task_count<1 || row.task_count>10000) return null;
    const key=row.task_key+":"+row.outcome;
    if (seen.has(key)) return null;
    seen.add(key);
    entries.push(Object.freeze({task_key:row.task_key,outcome:row.outcome,task_count:row.task_count}));
  }
  const review=entries.filter(row=>row.outcome==="qa_failed" && row.task_count>=2)
    .map(row=>row.task_key).sort();
  return Object.freeze({state:v.state,window_days:30,observed_at:v.observed_at,
    entries:Object.freeze(entries),review_task_keys:Object.freeze(review),release_authorized:false});
}
