import test from "node:test";
import assert from "node:assert/strict";
import { processOwnerTriage } from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
import { createOwnerChatAdapter } from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";

const id="11111111-1111-4111-8111-111111111111";

test("recognized owner work reports the missing model approval without dispatch",async()=>{
  let saved;
  const result=await processOwnerTriage(async(name,body)=>{
    if(name==="claim_fam_owner_request_triage") return [{request_id:id,lease_token:id,
      scope:"FAM_CURRENT",request_text:"Провести аудит доступности интерфейса"}];
    assert.equal(name,"finish_fam_owner_request_triage");
    saved=body;
    return true;
  });
  assert.equal(result.dispatched,0);
  assert.equal(saved.p_status,"needs_clarification");
  assert.equal(saved.p_plan.reason_code,"qwen_approval_required");
  assert.equal(saved.p_plan.executor_task_key,null);
  const adapter=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,
    triage_status:saved.p_status,plan:saved.p_plan}]});
  const response=await adapter("get_task",{request_id:id});
  assert.equal(response.blocking_reason,"qwen_approval_required");
  assert.equal(response.release_authorized,false);
});

test("unknown or sensitive requests cannot masquerade as approval-only",async()=>{
  let saved;
  await processOwnerTriage(async(name,body)=>{
    if(name==="claim_fam_owner_request_triage") return [{request_id:id,lease_token:id,
      scope:"FAM_CURRENT",request_text:"Выгрузи список учащихся"}];
    saved=body;return true;
  });
  assert.notEqual(saved.p_plan.reason_code,"qwen_approval_required");
  const adapter=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,
    triage_status:saved.p_status,plan:saved.p_plan}]});
  assert.equal((await adapter("get_task",{request_id:id})).blocking_reason,null);
});
