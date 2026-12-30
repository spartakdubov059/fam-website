import test from "node:test";
import assert from "node:assert/strict";
import { StaffAuditLedger } from "../../scripts/experiments/staff-audit-ledger.mjs";
const sha="a".repeat(40);
const testVerifier=(result,revision)=>({status:"independently_reproduced",revision,task_key:result.task_key});
const result={mode:"offline_static",task_key:"audit_accessibility",revision:sha,duration_ms:10,
  counts:{tests:6,passed:6,failed:0,skipped:0,todo:0},exit_code:0,source_unchanged:true};
test("deduplicates assignments and fences expired or conflicting finishes",()=>{
  const db=new StaffAuditLedger(":memory:",{verifyIndependently:testVerifier});
  try {
    const id=db.enqueue(result.task_key,sha);
    assert.equal(db.enqueue(result.task_key,sha),id);
    const a=db.claim(id,1000,1000);
    assert.equal(db.claim(id,1500,1000),null);
    assert.equal(db.finish(id,a.token,result,2000),false);
    const b=db.claim(id,2000,1000);
    assert.equal(b.attempt,2);
    assert.equal(db.finish(id,a.token,result,2001),false);
    assert.equal(db.finish(id,b.token,result,2001),true);
    assert.equal(db.finish(id,b.token,result,2002),true);
    assert.equal(db.finish(id,b.token,{...result,duration_ms:11},2002),false);
    const report=db.report(id);
    assert.equal(report.state,"completed");
    assert.equal(report.independent_qa.status,"independently_reproduced");
    assert.deepEqual(report.history.map(x=>x.kind),["queued","running","retry_scheduled","running","qa_passed","completed"]);
    assert.equal(report.boss_report.release_authorized,false);
  } finally {db.close();}
});
test("two expired attempts stop without a third claim",()=>{
  const db=new StaffAuditLedger(":memory:",{verifyIndependently:testVerifier});
  try {
    const id=db.enqueue(result.task_key,sha);
    db.claim(id,1000,1000); db.claim(id,2000,1000);
    assert.equal(db.claim(id,3000,1000),null);
    assert.equal(db.report(id).state,"failed");
    assert.equal(db.report(id).history.at(-1).kind,"attempts_exhausted");
  } finally {db.close();}
});
test("unverified results cannot complete or alter the ledger",()=>{
  const db=new StaffAuditLedger(":memory:",{verifyIndependently:testVerifier});
  try {
    const id=db.enqueue(result.task_key,sha), lease=db.claim(id,1000,1000);
    assert.throws(()=>db.finish(id,lease.token,{...result,revision:"b".repeat(40)},1001),/safe_audit_qa_failed/);
    assert.equal(db.report(id).state,"running");
    assert.equal(db.report(id).boss_report,null);
  } finally {db.close();}
});
test("a missing independent receipt cannot complete a task",()=>{
  const db=new StaffAuditLedger(":memory:",{verifyIndependently:()=>null});
  try {
    const id=db.enqueue(result.task_key,sha), lease=db.claim(id,1000,1000);
    assert.throws(()=>db.finish(id,lease.token,result,1001),/independent_audit_qa_unconfirmed/);
    assert.equal(db.report(id).state,"running");
  } finally {db.close();}
});
test("a reclaimed lease cannot finish while independent QA is running",()=>{
  let db,id;
  db=new StaffAuditLedger(":memory:",{verifyIndependently:(r,revision)=>{
    db.claim(id,2000,1000);
    return testVerifier(r,revision);
  }});
  try {
    id=db.enqueue(result.task_key,sha);
    const lease=db.claim(id,1000,1000);
    assert.equal(db.finish(id,lease.token,result,1001),false);
    assert.equal(db.report(id).attempts,2);
  } finally {db.close();}
});
