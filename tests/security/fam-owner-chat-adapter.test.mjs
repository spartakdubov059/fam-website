import test from "node:test";
import assert from "node:assert/strict";
import {createOwnerChatAdapter} from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";
import {processOwnerTriage} from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
const id="8d9f09ef-168c-43c5-9927-6a576a06d83f", key="4f4f0114-d465-44bd-bbb5-4448d2bb7b42", task="0e9f09ef-168c-43c5-9927-6a576a06d83f";
const args={command:"audit_accessibility",scope:"FAM_CURRENT",idempotency_key:key};
test("two chat adapters share the existing RPC contract and real Boss routing, with synthetic storage",async()=>{
  let stored=null, plan=null, calls=0;
  const ownerRpc=async(name,p)=>{
    if(name==="submit_fam_owner_request"){
      const inserted=!stored;
      if(stored)assert.deepEqual(p,stored);
      else stored=p;
      return [{request_id:id,request_status:"triage_pending",inserted}];
    }
    assert.equal(name,"get_fam_owner_request_triage");
    assert.equal(p.p_request_id,id);
    return plan?[{request_id:id,triage_status:"task_queued",plan,task_id:task,task_status:"queued",task_result:null}]:[];
  };
  const chatGPT=createOwnerChatAdapter({ownerRpc}), alice=createOwnerChatAdapter({ownerRpc});
  assert.equal((await chatGPT("submit_task",args)).request_id,id);
  assert.equal((await alice("submit_task",args)).duplicate,true);
  assert.equal((await alice("get_task",{request_id:id})).code,"not_found_or_not_yet_triaged");
  const result=await processOwnerTriage(async(name,p)=>{
    if(name==="claim_fam_owner_request_triage")return [{request_id:id,lease_token:key,scope:stored.p_scope,request_text:stored.p_request_text}];
    assert.equal(name,"finish_fam_owner_request_triage");assert.equal(p.p_request_id,id);
    assert.equal(p.p_status,"task_queued");assert.equal(p.p_plan.executor_task_key,"audit_accessibility");
    plan=p.p_plan;calls++;return true;
  });
  assert.equal(result.dispatched,1);assert.equal(calls,1);
  const a=await alice("get_boss_report",{request_id:id}),b=await chatGPT("get_task",{request_id:id});
  assert.deepEqual(a,b);assert.equal(a.task_id,task);assert.equal(a.task_status,"queued");assert.equal(a.release_authorized,false);
});
test("rejects unapproved operations, identity, raw text and malformed commands before RPC",async()=>{
  let n=0;const call=createOwnerChatAdapter({ownerRpc:async()=>{n++;throw Error("unexpected")}});
  for(const a of [{...args,request_text:"free text"},{...args,owner_id:id},{...args,command:"__proto__"},{...args,idempotency_key:"bad"}])assert.equal((await call("submit_task",a)).ok,false);
  for(const op of ["pause_task","change_priority","approve","reject","history","preview","merge","deploy"])assert.equal((await call(op,{request_id:id})).code,"operation_not_enabled");
  assert.equal(n,0);
});
test("unknown transport outcome is never retried automatically, and errors are sanitized",async()=>{
  let n=0;const call=createOwnerChatAdapter({ownerRpc:async()=>{n++;throw Error("private backend details")}});
  assert.deepEqual(await call("submit_task",args),{ok:false,code:"owner_rpc_unconfirmed"});
  assert.equal(n,1);
});
test("rejects wrong receipt or unrecognized task states and projects only fixed codes",async()=>{
  const call=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"task_queued",plan:{lead_role:"technical",next_step:"queue_fixed_qwen_audit",raw:"PRIVATE"},task_id:task,task_status:"queued",task_result:"PRIVATE",secret:"PRIVATE"}]});
  const result=await call("get_task",{request_id:id});
  assert.equal(result.ok,true);assert.equal(result.task_result,null);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  const bad=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:task,triage_status:"task_queued"}]});
  assert.equal((await bad("get_task",{request_id:id})).ok,false);
});
