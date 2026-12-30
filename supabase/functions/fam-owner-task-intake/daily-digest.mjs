import { projectStaffVerifiedMemory } from "../_shared/fam-staff-verified-memory.mjs";
import { buildDailyTeamAdvice } from "../_shared/fam-team-advisor.mjs";
import { checkedTeamAdvice } from "../_shared/fam-team-advisor-qa.mjs";
const roles = new Set(["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]);
const counts = ["active","completed_24h","failed_or_blocked_24h","plans_24h"];
const exact = (value,keys) => value && typeof value==="object" && !Array.isArray(value) &&
  Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));

// Never pass free-form report text or extra fields through the owner boundary.
export function projectOwnerDailyDigest(value, now=Date.now()) {
  const hasMemory=value && Object.hasOwn(value,"technical_memory");
  if (!exact(value,["scope","report_date","generated_at","roles","release_authorized",...(hasMemory?["technical_memory"]:[])]) ||
      value.scope!=="FAM_CURRENT" || value.release_authorized!==false ||
      typeof value.report_date!=="string" || !/^\d{4}-\d\d-\d\d$/.test(value.report_date) ||
      typeof value.generated_at!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value.generated_at)) return null;
  const generated=Date.parse(value.generated_at);
  if (!Number.isFinite(generated) || generated>now+300000 || now-generated>48*3600000 ||
      new Date(generated).toISOString().slice(0,10)!==value.report_date ||
      !Array.isArray(value.roles) || value.roles.length!==roles.size ||
      new Set(value.roles.map(row=>row?.role)).size!==roles.size ||
      value.roles.some(row=>!exact(row,["role",...counts]) || !roles.has(row.role) ||
        counts.some(key=>!Number.isSafeInteger(row[key]) || row[key]<0 || row[key]>999999999))) return null;
  const memory=hasMemory && value.technical_memory!==null ? projectStaffVerifiedMemory(value.technical_memory) : null;
  if (hasMemory && value.technical_memory!==null && (!memory ||
      Math.abs(Date.parse(memory.observed_at)-generated)>300000)) return null;
  return Object.freeze({technical_memory:memory,scope:value.scope,report_date:value.report_date,generated_at:value.generated_at,
    roles:Object.freeze(value.roles.map(row=>Object.freeze({role:row.role,...Object.fromEntries(counts.map(key=>[key,row[key]]))}))),
    team_advisory:checkedTeamAdvice(value.roles,buildDailyTeamAdvice(value.roles),"daily"),release_authorized:false});
}
