import test from "node:test";
import assert from "node:assert/strict";
import { projectStaffVerifiedMemory } from "../../supabase/functions/_shared/fam-staff-verified-memory.mjs";
const snapshot={version:1,role:"technical",state:"observed",window_days:30,
  observed_at:"2026-12-30T12:00:00Z",entries:[
    {task_key:"audit_accessibility",outcome:"qa_failed",task_count:2},
    {task_key:"audit_accessibility",outcome:"qa_passed",task_count:1},
    {task_key:"owner_code_request",outcome:"qa_failed",task_count:1},
  ]};
test("Boss receives bounded stage evidence and advisory only",()=>{
  const report=projectStaffVerifiedMemory(snapshot);
  assert.deepEqual(report.review_task_keys,["audit_accessibility"]);
  assert.equal(report.release_authorized,false);
  assert.equal(Object.hasOwn(report,"success_rate"),false);
});
test("rejects foreign, duplicate, private and inconsistent memory",()=>{
  for (const change of [
    {role:"legal"},{window_days:1},{observed_at:"invalid"},{state:"unavailable"},
    {entries:[...snapshot.entries,snapshot.entries[0]]},
    {entries:[{task_key:"FAM_RU",outcome:"qa_failed",task_count:1}]},
    {entries:[{...snapshot.entries[0],description:"private"}]},
    {entries:[{...snapshot.entries[0],task_count:-1}]},
  ]) assert.equal(projectStaffVerifiedMemory({...snapshot,...change}),null);
  assert.equal(projectStaffVerifiedMemory({...snapshot,state:"unavailable",entries:[]}).state,"unavailable");
});
