import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { triageOwnerRequest } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { verifyOwnerPlan } from "../../supabase/functions/fam-agent-worker/owner-plan-qa.mjs";
import { verifyStaffSafeAudit, buildStaffAuditReport } from "./staff-safe-audit-qa.mjs";

// No arbitrary command, path, prompt, credentials or user data. These are
// existing, read-only tests on the checked-out repository, not a live site.
const AUDITS = Object.freeze({
  audit_accessibility: { request:"Проведи аудит доступности интерфейса", test:"tests/security/site-a11y-seo.test.mjs" },
  audit_client_resilience: { request:"Проверь загрузку объявлений", test:"tests/security/listings-resilience.test.mjs" },
  audit_frontend_runtime: { request:"Проверь ошибки JavaScript в браузере", test:"tests/security/site-error-monitor.test.mjs" },
});
const env = () => ({PATH:process.env.PATH || "/usr/bin:/bin", NODE_ENV:"test"});
const git = args => execFileSync("git",args,{encoding:"utf8",env:env(),timeout:10000}).trim();
const inputs = ["index.html","robots.txt","sitemap.xml","supabase/migrations",
  "supabase/functions/fam-agent-worker/index.ts", ...Object.values(AUDITS).map(a=>a.test)];
function sourceRevision() {
  const sha=git(["rev-parse","HEAD"]);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error("revision_unavailable");
  // A result must be bound to the committed inputs, not a dirty checkout.
  git(["diff","--quiet","HEAD","--",...inputs]);
  return sha;
}
export function parseTapCounts(tap) {
  if (typeof tap!=="string") throw Error("invalid_test_output");
  const count = key => {
    const matches=[...tap.matchAll(new RegExp("^# "+key+" ([0-9]+)$","gm"))];
    if (matches.length!==1) throw Error("invalid_test_output");
    return Number(matches[0][1]);
  };
  return {tests:count("tests"),passed:count("pass"),failed:count("fail"),
    skipped:count("skipped"),todo:count("todo")};
}
export function runStaffSafeAudit(taskKey) {
  if (!Object.hasOwn(AUDITS,taskKey)) throw Error("unknown_safe_audit");
  const audit=AUDITS[taskKey], request={scope:"FAM_CURRENT",request_text:audit.request};
  const plan=triageOwnerRequest(request);
  verifyOwnerPlan(plan,request);
  if (plan.status!=="task_queued" || plan.plan.executor_task_key!==taskKey) throw Error("audit_route_mismatch");
  const revision=sourceRevision(), started=Date.now();
  const run=spawnSync(process.execPath,["--test","--test-reporter=tap",audit.test],
    {encoding:"utf8",env:env(),timeout:30000,maxBuffer:1024*1024});
  const result={mode:"offline_static",task_key:taskKey,revision,
    duration_ms:Math.max(0,Date.now()-started),counts:parseTapCounts(run.stdout),
    exit_code:run.status,source_unchanged:sourceRevision()===revision};
  const qa=verifyStaffSafeAudit(result,revision);
  return Object.freeze({assignment:taskKey,lead_role:"technical",result,qa,
    boss_report:buildStaffAuditReport(result,revision)});
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const keys=process.argv[2]==="all" ? Object.keys(AUDITS) : [process.argv[2]];
    const reports=keys.map(runStaffSafeAudit);
    console.log(JSON.stringify(reports,null,2));
    if (reports.some(r=>r.boss_report.state==="static_checks_failed")) process.exitCode=1;
  } catch {
    console.error("staff_safe_audit_unconfirmed");
    process.exitCode=1;
  }
}
