import test from "node:test";
import assert from "node:assert/strict";
import {parseTapCounts} from "../../scripts/experiments/staff-safe-audit.mjs";
import {verifyStaffSafeAudit} from "../../scripts/experiments/staff-safe-audit-qa.mjs";
const sha="a".repeat(40);
const good={mode:"offline_static",task_key:"audit_accessibility",revision:sha,duration_ms:10,
  counts:{tests:6,passed:6,failed:0,skipped:0,todo:0},exit_code:0,source_unchanged:true};
test("TAP summary must be complete and unique",()=>{
  assert.deepEqual(parseTapCounts("# tests 6\n# pass 6\n# fail 0\n# skipped 0\n# todo 0\n"),
    good.counts);
  assert.throws(()=>parseTapCounts("# tests 6\n# pass 6\n# pass 6\n"));
});
test("QA rejects partial, failed, stale and altered results",()=>{
  assert.equal(verifyStaffSafeAudit(good,sha).release_authorized,false);
  for (const patch of [{revision:"b".repeat(40)},{source_unchanged:false},{exit_code:1},
    {task_key:"arbitrary"},{counts:{...good.counts,skipped:1}},
    {counts:{...good.counts,tests:1,passed:1}},{release_authorized:true}])
    assert.throws(()=>verifyStaffSafeAudit({...good,...patch},sha),/safe_audit_qa_failed/);
});

test("a failed synthetic test produces a Boss report requesting Inspector review", async ()=>{
  const {spawnSync}=await import("node:child_process");
  const {buildStaffAuditReport}=await import("../../scripts/experiments/staff-safe-audit-qa.mjs");
  const run=spawnSync(process.execPath,["--test","--test-reporter=tap",
    "tests/fixtures/staff-safe-audit-failure.fixture.mjs"],
    {encoding:"utf8",env:{PATH:process.env.PATH || "/usr/bin:/bin"},timeout:10000});
  assert.equal(run.status,1);
  const counts=parseTapCounts(run.stdout);
  assert.deepEqual(counts,{tests:6,passed:5,failed:1,skipped:0,todo:0});
  const result={...good,counts,exit_code:run.status};
  const report=buildStaffAuditReport(result,sha);
  assert.equal(report.state,"static_checks_failed");
  assert.deepEqual(report.inspector_review,{required:true,reason:"offline_static_check_failed"});
  assert.equal(report.production_verified,false);
  assert.equal(report.release_authorized,false);
  assert.throws(()=>buildStaffAuditReport({...result,exit_code:0},sha),/safe_audit_qa_failed/);
});
