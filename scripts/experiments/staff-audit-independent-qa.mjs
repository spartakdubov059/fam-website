import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyStaffSafeAudit } from "./staff-safe-audit-qa.mjs";

// Separate process, fixed test paths, no credentials or arbitrary commands.
const TESTS = Object.freeze({
  audit_accessibility: "tests/security/site-a11y-seo.test.mjs",
  audit_client_resilience: "tests/security/listings-resilience.test.mjs",
  audit_frontend_runtime: "tests/security/site-error-monitor.test.mjs",
});
const env = () => ({ PATH: process.env.PATH || "/usr/bin:/bin", NODE_ENV: "test" });
const git = args => execFileSync("git", args, {encoding:"utf8",env:env(),timeout:10000}).trim();
const fail = () => { throw Error("independent_audit_qa_unconfirmed"); };
export function runIndependentAuditQa(result, revision) {
  verifyStaffSafeAudit(result, revision);
  const test = TESTS[result.task_key];
  if (!test || git(["rev-parse","HEAD"]) !== revision) fail();
  const inputs = ["index.html","robots.txt","sitemap.xml","supabase/migrations",
    "supabase/functions/fam-agent-worker/index.ts", ...Object.values(TESTS)];
  git(["diff","--quiet","HEAD","--",...inputs]);
  const run = spawnSync(process.execPath, ["--test","--test-reporter=tap",test],
    {encoding:"utf8",env:env(),timeout:30000,maxBuffer:1024*1024});
  const count = key => {
    const matches = [...(run.stdout || "").matchAll(new RegExp("^# "+key+" ([0-9]+)$","gm"))];
    if (matches.length !== 1) fail();
    return Number(matches[0][1]);
  };
  const actual = {tests:count("tests"),passed:count("pass"),failed:count("fail"),
    skipped:count("skipped"),todo:count("todo")};
  if (run.status !== result.exit_code ||
      Object.keys(actual).some(key => actual[key] !== result.counts[key]) ||
      git(["rev-parse","HEAD"]) !== revision) fail();
  git(["diff","--quiet","HEAD","--",...inputs]);
  return {status:"independently_reproduced",revision,task_key:result.task_key,
    outcome:actual.failed ? "checks_failed" : "checks_passed"};
}
export function verifyStaffAuditIndependently(result, revision) {
  const script = fileURLToPath(import.meta.url);
  const run = spawnSync(process.execPath,[script],{input:JSON.stringify({result,revision}),
    encoding:"utf8",env:env(),timeout:45000,maxBuffer:65536});
  if (run.status !== 0) fail();
  let receipt;
  try { receipt=JSON.parse(run.stdout); } catch { fail(); }
  if (receipt.status !== "independently_reproduced" || receipt.revision !== revision ||
      receipt.task_key !== result.task_key) fail();
  return receipt;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {result,revision}=JSON.parse(readFileSync(0,"utf8"));
    console.log(JSON.stringify(runIndependentAuditQa(result,revision)));
  } catch {
    console.error("independent_audit_qa_unconfirmed");
    process.exitCode=1;
  }
}
