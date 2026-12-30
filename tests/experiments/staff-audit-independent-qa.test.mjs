import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { runStaffSafeAudit } from "../../scripts/experiments/staff-safe-audit.mjs";
import { verifyStaffAuditIndependently } from "../../scripts/experiments/staff-audit-independent-qa.mjs";
test("separate QA reproduces a real audit and rejects plausible altered counts",()=>{
  const revision=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
  const result=runStaffSafeAudit("audit_accessibility").result;
  assert.equal(verifyStaffAuditIndependently(result,revision).status,"independently_reproduced");
  const counts={...result.counts,tests:result.counts.tests+1,passed:result.counts.passed+1};
  assert.throws(()=>verifyStaffAuditIndependently({...result,counts},revision),/independent_audit_qa_unconfirmed/);
  assert.throws(()=>verifyStaffAuditIndependently(result,"a".repeat(40)),/independent_audit_qa_unconfirmed/);
});
