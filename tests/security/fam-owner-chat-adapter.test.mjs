import test from "node:test";
import assert from "node:assert/strict";
import {createOwnerChatAdapter} from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";
import {processOwnerTriage} from "../../supabase/functions/fam-agent-worker/owner-triage.mjs";
const id="8d9f09ef-168c-43c5-9927-6a576a06d83f", key="4f4f0114-d465-44bd-bbb5-4448d2bb7b42", task="0e9f09ef-168c-43c5-9927-6a576a06d83f";
const args={command:"audit_accessibility",scope:"FAM_CURRENT",idempotency_key:key};
test("support failure is reported only for the bounded terminal code",async()=>{
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{support_failure:value}}]})("get_boss_report",{request_id:id});
 assert.equal((await call({code:"support_check_failed",attempts:2})).support_failure,"support_check_failed");
 for(const value of [{code:"support_check_retry",attempts:1},{code:"support_check_failed",attempts:1},
   {code:"private_error",attempts:2}]) assert.equal((await call(value)).support_failure,undefined);
});
test("support evidence is bound to the planned roles and cannot grant approval",async()=>{
 const review={version:1,contract_valid:true,roles:[{role:"safety",state:"issues_found"},
   {role:"quality",state:"plan_contract_checked"}],security_checks:{protected_rpc_permissions:false,
   private_tables_rls_enabled:true,private_tables_no_client_grants:true},
   observations:{technical:null,operations:null,legal_topics:[]},release_authorized:false,
   checked_at:"2026-12-21T10:00:00+00:00"};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"legal",support_roles:["safety","quality"],support_review:value}}]});
 assert.equal((await call(review)("get_boss_report",{request_id:id})).support_review.roles[0].state,"issues_found");
 for(const bad of [{...review,release_authorized:true},{...review,raw:"private"},
   {...review,roles:[{role:"safety",state:"catalog_checks_passed"},review.roles[1]]},
   {...review,roles:[{role:"legal",state:"approved"}]},
   {...review,security_checks:null},{...review,checked_at:"invalid"},
   {...review,observations:{technical:null,operations:null,legal_topics:["private"]}}]) {
   assert.equal((await call(bad)("get_boss_report",{request_id:id})).support_review,null);
 }
});
test("technical and legal support observations remain bounded and advisory",async()=>{
 const review={version:1,contract_valid:true,release_authorized:false,checked_at:"2026-12-21T10:00:00Z",
   roles:[{role:"technical",state:"aggregate_observed"},{role:"quality",state:"plan_contract_checked"},
     {role:"orchestrator",state:"routing_checked"}],security_checks:null,
   observations:{technical:{state:"issue",consecutive_issues:1,reasons:["schedule"]},
     operations:{queued:2,claimed:0,in_progress:0,failed_last_24h:1,expired_leases:0,oldest_queued_minutes:3},legal_topics:[]}};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"safety",support_roles:["technical","quality","orchestrator"],support_review:value}}]});
 assert.equal((await call(review)("get_boss_report",{request_id:id})).support_review.observations.technical.state,"issue");
 for(const bad of [{...review,observations:{...review.observations,technical:{...review.observations.technical,reasons:["raw"]}}},
   {...review,observations:{...review.observations,operations:{...review.observations.operations,queued:-1}}},
   {...review,roles:[{role:"technical",state:"aggregate_observed"}]}]) {
   assert.equal((await call(bad)("get_boss_report",{request_id:id})).support_review,null);
 }
});
test("legal advice is projected only for the matching role and fixed topics",async()=>{
 const advisory={version:1,role:"legal",status:"human_review_pending",source_verification:"not_performed",
   release_authority:false,topics:["personal_data","access_control"]};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"legal",next_step:"legal_advisory",legal_advisory:value}}]});
 const result=await call(advisory)("get_task",{request_id:id});
 assert.deepEqual(result.legal_advisory.topics,["personal_data","access_control"]);
 assert.equal(result.legal_advisory.release_authorized,false);
 assert.deepEqual(result.legal_advisory.guidance.map(item=>item.topic),advisory.topics);
 for(const item of result.legal_advisory.guidance){
   assert.ok(item.recommendation && item.qa_check);
   assert.equal(item.alternatives.length,2);
 }
 const general=await call({...advisory,topics:["general_review"]})("get_task",{request_id:id});
 assert.equal(general.legal_advisory.guidance[0].topic,"general_review");
 assert.equal(general.legal_advisory.source_verification,"not_performed");
 for(const bad of [{...advisory,release_authority:true},{...advisory,topics:["untrusted"]},
   {...advisory,topics:["personal_data","personal_data"]},{...advisory,raw:"private"},null]) {
   assert.equal((await call(bad)("get_task",{request_id:id})).legal_advisory,null);
 }
});
test("operations snapshots expose only bounded aggregate evidence",async()=>{
 const snapshot={version:1,role:"orchestrator",state:"observed",observed_at:"2026-12-17T10:00:00+00:00",
   queued:2,claimed:1,in_progress:0,failed_last_24h:0,expired_leases:0,oldest_queued_minutes:4};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"orchestrator",next_step:"inspect_aggregate_operations",operations_snapshot:value}}]});
 assert.equal((await call(snapshot)("get_task",{request_id:id})).operations_snapshot.queued,2);
 for(const bad of [{...snapshot,queued:-1},{...snapshot,queued:"2"},{...snapshot,raw:"private"},
   {...snapshot,observed_at:"unknown"},{...snapshot,state:"unknown"}]) {
   assert.equal((await call(bad)("get_task",{request_id:id})).operations_snapshot,null);
 }
});
test("security snapshots reject unverified fields and preserve failed checks",async()=>{
 const snapshot={version:1,role:"safety",state:"observed",observed_at:"2026-12-17T10:00:00+00:00",
   protected_rpc_permissions:true,private_tables_rls_enabled:false,private_tables_no_client_grants:true};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"safety",next_step:"security_review",security_snapshot:value}}]});
 assert.equal((await call(snapshot)("get_task",{request_id:id})).security_snapshot.private_tables_rls_enabled,false);
 for(const bad of [{...snapshot,protected_rpc_permissions:"true"},{...snapshot,raw:"private"},
   {...snapshot,observed_at:"unknown"},{...snapshot,state:"approved"}]) {
   assert.equal((await call(bad)("get_task",{request_id:id})).security_snapshot,null);
 }
});
test("development advice exposes fixed hypotheses without release authority",async()=>{
 const advice={version:1,role:"growth",release_authority:false,state:"confirmed",latest_report_date:"2026-12-17",
   proposal_keys:["review_listing_discovery"]};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"growth",next_step:"prepare_safe_preview_options",development_advisory:value}}]});
 const projected=(await call(advice)("get_task",{request_id:id})).development_advisory;
 assert.deepEqual(projected.proposal_keys,["review_listing_discovery"]);
 assert.equal(projected.briefs[0].key,"review_listing_discovery");
 assert.equal(projected.briefs[0].authority,"recommendation_only");
 assert.equal(projected.briefs[0].design_brief.status,"proposal_only");
 assert.ok(projected.briefs[0].design_brief.acceptance_checks.length);
 assert.ok(projected.briefs[0].design_brief.risks.length);
 assert.equal(projected.release_authorized,false);
 assert.equal(projected.qa_status,"not_evaluated");
 assert.equal((await call({...advice,qa_status:"passed"})("get_task",{request_id:id})).development_advisory.qa_status,"passed");
 const failed=(await call({...advice,state:"unavailable",latest_report_date:null,proposal_keys:[],qa_status:"failed"})(
   "get_task",{request_id:id})).development_advisory;
 assert.equal(failed.qa_status,"failed");
 assert.deepEqual(failed.briefs,[]);
 for(const bad of [{...advice,release_authority:true},{...advice,proposal_keys:["unknown"]},
   {...advice,state:"no_data"},{...advice,raw:"private"},{...advice,qa_status:"failed"},
   {...advice,qa_status:"invented"}]) {
   assert.equal((await call(bad)("get_task",{request_id:id})).development_advisory,null);
 }
});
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
  }, "fam-agent-worker-v1", { experimentalQwenApproved: true });
  assert.equal(result.dispatched,1);assert.equal(calls,1);
  const a=await alice("get_boss_report",{request_id:id}),b=await chatGPT("get_task",{request_id:id});
  assert.deepEqual(a,b);assert.equal(a.task_id,task);assert.equal(a.task_status,"queued");assert.equal(a.release_authorized,false);
});
test("rejects unapproved operations, identity, raw text and malformed commands before RPC",async()=>{
  let n=0;const call=createOwnerChatAdapter({ownerRpc:async()=>{n++;throw Error("unexpected")}});
  for(const a of [{...args,request_text:"free text"},{...args,owner_id:id},{...args,command:"__proto__"},{...args,idempotency_key:"bad"}])assert.equal((await call("submit_task",a)).ok,false);
  for(const op of ["approve","reject","preview","merge","deploy"])assert.equal((await call(op,{request_id:id})).code,"operation_not_enabled");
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

test("owner status projection accepts only truthful QA and PR lifecycle codes",async()=>{
  const call=createOwnerChatAdapter({ownerRpc:async(_name,args)=>[{request_id:args.p_request_id,triage_status:"task_queued",task_id:task,task_status:"in_progress",task_result:"qa_passed",plan:{lead_role:"technical",next_step:"queue_fixed_qwen_audit"}}]});
  const qa=await call("get_task",{request_id:id});
  assert.equal(qa.task_result,"qa_passed");
  const pr=createOwnerChatAdapter({ownerRpc:async(_name,args)=>[{request_id:args.p_request_id,triage_status:"task_queued",task_id:task,task_status:"in_progress",task_result:"pr_created",pr_number:4242,plan:{lead_role:"technical",next_step:"queue_fixed_qwen_audit"}}]});
  const prStatus=await pr("get_task",{request_id:id});
  assert.equal(prStatus.task_result,"pr_created");
  assert.equal(prStatus.pr_number,4242);
  assert.equal(prStatus.pr_url,"https://github.com/spartakdubov059/fam-website/pull/4242");
  const invalidPr=createOwnerChatAdapter({ownerRpc:async(_name,args)=>[{request_id:args.p_request_id,triage_status:"task_queued",task_id:task,task_status:"in_progress",task_result:"pr_created",pr_number:0,plan:{}}]});
  assert.equal((await invalidPr("get_task",{request_id:id})).code,"status_unverified");
  const untrusted=createOwnerChatAdapter({ownerRpc:async(_name,args)=>[{request_id:args.p_request_id,triage_status:"task_queued",task_id:task,task_status:"in_progress",task_result:"owner_approved",plan:{}}]});
  assert.equal((await untrusted("get_task",{request_id:id})).code,"status_unverified");
  const approved=createOwnerChatAdapter({ownerRpc:async(_name,args)=>[{request_id:args.p_request_id,triage_status:"task_queued",task_id:task,task_status:"awaiting_approval",task_result:"owner_approved",pr_number:4242,plan:{}}]});
  assert.equal((await approved("get_task",{request_id:id})).pr_number,4242);
});

test("history is bounded, projects only safe fields, and reports control versions",async()=>{
 const call=createOwnerChatAdapter({ownerRpc:async(name,p)=>{
   assert.equal(name,"list_fam_owner_chat_requests");assert.deepEqual(p,{p_limit:10});
   return [{request_id:id,scope:"FAM_CURRENT",triage_status:"paused",task_id:null,task_status:null,priority:"high",control_version:2,request_text:"PRIVATE"}];
 }});
 const result=await call("history",{limit:10});
 assert.equal(result.ok,true);assert.equal(result.items[0].control_version,2);assert.equal(result.items[0].triage_status,"paused");
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 for(const limit of [0,21,1.1,null])assert.equal((await call("history",{limit})).ok,false);
});
test("control uses stable operation ID and expected version, rejects active/stale or malformed replies",async()=>{
 let n=0;
 const operation_id="77777777-7777-4777-8777-777777777777";
 const call=createOwnerChatAdapter({ownerRpc:async(name,p)=>{
   n++;assert.equal(name,"control_fam_owner_chat_request");
   assert.deepEqual(p,{p_request_id:id,p_operation_id:operation_id,p_expected_version:1,p_operation:"pause"});
   return [{request_id:id,triage_status:"paused",priority:"high",control_version:2,duplicate:n===2}];
 }});
 const a={request_id:id,operation_id,expected_version:1};
 assert.equal((await call("pause_task",a)).duplicate,false);
 assert.equal((await call("pause_task",a)).duplicate,true);
 assert.equal((await call("pause_task",{...a,owner_id:id})).ok,false);
 assert.equal(n,2);
 const stale=createOwnerChatAdapter({ownerRpc:async()=>[]});
 assert.equal((await stale("pause_task",a)).code,"control_not_applied_refresh_history");
 const malformed=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"queued",priority:"high",control_version:2,duplicate:false}]});
 assert.equal((await malformed("pause_task",a)).code,"control_receipt_unverified");
});
test("chat execution is limited to the currently implemented FAM_CURRENT worker",async()=>{
 let n=0;const call=createOwnerChatAdapter({ownerRpc:async()=>{n++;throw Error("unexpected")}});
 assert.equal((await call("submit_task",{...args,scope:"FAM_RU"})).ok,false);assert.equal(n,0);
});

test("unverified completion remains distinct from no-patch and approval",async()=>{
 const call=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"task_queued",
   task_id:task,task_status:"completed",task_result:"completion_unverified",plan:{}}]});
 const result=await call("get_task",{request_id:id});
 assert.equal(result.task_result,"completion_unverified");
 assert.equal(result.release_authorized,false);
 assert.equal(result.pr_number,null);
});

test("operations projection preserves the actual nine-role SQL snapshot and rejects malformed staff",async()=>{
 const roles=["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"];
 const staff=roles.map(role=>({role,queue_active:1,queue_completed_7d:2,queue_failed_7d:0,plans_7d:3}));
 const snapshot={version:1,role:"orchestrator",state:"observed",observed_at:"2026-12-17T10:00:00+00:00",
   queued:2,claimed:1,in_progress:0,failed_last_24h:0,expired_leases:0,oldest_queued_minutes:4,staff};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"orchestrator",next_step:"inspect_aggregate_operations",operations_snapshot:value}}]});
 const result=(await call(snapshot)("get_task",{request_id:id})).operations_snapshot;
 assert.equal(result.queued,2); assert.deepEqual(result.staff,staff);
 assert.equal(result.team_advisory.state,"checked_no_signal");
 const signals=staff.map((row,i)=>i===0?{...row,queue_failed_7d:3}:row);
 const advised=(await call({...snapshot,staff:signals})("get_task",{request_id:id})).operations_snapshot.team_advisory;
 assert.equal(advised.release_authorized,false);
 assert.equal(advised.proposals[0].role,signals[0].role);
 for(const bad of [staff.slice(1),[...staff.slice(1),staff[1]],staff.map((r,i)=>i? r:{...r,raw:"private"}),
   staff.map((r,i)=>i? r:{...r,queue_active:-1})]) {
   assert.equal((await call({...snapshot,staff:bad})("get_task",{request_id:id})).operations_snapshot,null);
 }
});
test("technical snapshots never claim the owner's specific issue is verified",async()=>{
 const snapshot={version:1,role:"safety",state:"issue",consecutive_issues:1,reasons:["schedule"],
   checked_at:"2026-12-17T10:00:00+00:00",request_issue_verified:false};
 const call=value=>createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
   plan:{lead_role:"safety",next_step:"confirm_technical_issue",technical_snapshot:value}}]});
 const result=(await call(snapshot)("get_task",{request_id:id})).technical_snapshot;
 assert.equal(result.state,"issue"); assert.equal(result.request_issue_verified,false);
 for(const bad of [{...snapshot,request_issue_verified:true},{...snapshot,raw:"private"},
   {...snapshot,reasons:["unknown"]},{...snapshot,consecutive_issues:0},
   {...snapshot,state:"repeated_issue"},{...snapshot,checked_at:"unknown"}]) {
   assert.equal((await call(bad)("get_task",{request_id:id})).technical_snapshot,null);
 }
});

test("changed PR revision remains visible without granting release authority", async () => {
  const call = createOwnerChatAdapter({ ownerRpc: async () => [{ request_id: id, triage_status: "task_queued",
    task_id: task, task_status: "blocked", task_result: "revision_changed", pr_number: 42, plan: {} }] });
  const result = await call("get_task", { request_id: id });
  assert.equal(result.task_result, "revision_changed");
  assert.equal(result.pr_number, 42);
  assert.equal(result.release_authorized, false);
});


test("reviewed code commands reach Boss triage without forwarding free text",async()=>{
  for (const [command,canonical] of [["add_feedback_button","Добавь кнопку обратной связи на страницу проекта"],
    ["fix_announcements_display","Исправь отображение блока объявлений на сайте"]]) {
    let submitted,plan;
    const call=createOwnerChatAdapter({ownerRpc:async(name,p)=>{
      if(name==="submit_fam_owner_request") {
        assert.equal(p.p_request_text,canonical); submitted=p;
        return [{request_id:id,request_status:"triage_pending",inserted:true}];
      }
      assert.equal(name,"get_fam_owner_request_triage");
      return [{request_id:id,triage_status:"task_queued",plan,task_id:task,task_status:"queued"}];
    }});
    assert.equal((await call("submit_task",{...args,command})).ok,true);
    const result=await processOwnerTriage(async(name,p)=>{
      if(name==="claim_fam_owner_request_triage")return [{request_id:id,lease_token:key,
        scope:submitted.p_scope,request_text:submitted.p_request_text}];
      assert.equal(name,"finish_fam_owner_request_triage");
      assert.equal(p.p_status,"task_queued");assert.equal(p.p_plan.executor_task_key,"owner_code_request");
      plan=p.p_plan;return true;
    }, "fam-agent-worker-v1", { experimentalQwenApproved: true });
    assert.equal(result.dispatched,1);
    const status=await call("get_task",{request_id:id});
    assert.equal(status.next_step,"queue_owner_ui_change");assert.equal(status.release_authorized,false);
    assert.equal((await call("submit_task",{...args,command,request_text:"extra instruction"})).ok,false);
  }
});

test("every supported legal topic returns bounded alternatives without legal approval", async () => {
  const topics=["personal_data","access_control","external_processing","moderation"];
  const advisory={version:1,role:"legal",status:"human_review_pending",
    source_verification:"not_performed",release_authority:false,topics};
  const call=createOwnerChatAdapter({ownerRpc:async()=>[{request_id:id,triage_status:"plan_ready",
    plan:{lead_role:"legal",next_step:"legal_advisory",legal_advisory:advisory}}]});
  const result=(await call("get_task",{request_id:id})).legal_advisory;
  assert.equal(result.release_authorized,false);
  assert.equal(result.source_verification,"not_performed");
  assert.deepEqual(result.guidance.map(item=>item.topic),topics);
  for(const item of result.guidance){
    assert.deepEqual(Object.keys(item).sort(),["alternatives","qa_check","recommendation","topic"]);
    assert.equal(item.alternatives.length,2);
    assert.ok(item.recommendation.length && item.qa_check.length);
  }
  assert.match(result.guidance.find(item=>item.topic==="external_processing").recommendation,/локальную обработку/);
  assert.match(result.guidance.find(item=>item.topic==="moderation").qa_check,/травли/);
});

test("staff and legal commands reach the existing non-model routes",async()=>{
  for (const [command,canonical,role,step] of [
    ["assess_team","Оцени эффективность сотрудников штаба","orchestrator","inspect_aggregate_operations"],
    ["review_legal_scope","Проверь юридический регламент","legal","legal_advisory"],
    ["inspect_staff_status","Покажи состояние штаба","orchestrator","inspect_aggregate_operations"],
  ]) {
    let submitted,plan;
    const call=createOwnerChatAdapter({ownerRpc:async(name,p)=>{
      if(name==="submit_fam_owner_request") {
        assert.equal(p.p_request_text,canonical); submitted=p;
        return [{request_id:id,request_status:"triage_pending",inserted:true}];
      }
      assert.equal(name,"get_fam_owner_request_triage");
      return [{request_id:id,triage_status:"plan_ready",plan}];
    }});
    assert.equal((await call("submit_task",{...args,command})).ok,true);
    const outcome=await processOwnerTriage(async(name,p)=>{
      if(name==="claim_fam_owner_request_triage")return [{request_id:id,lease_token:key,
        scope:submitted.p_scope,request_text:submitted.p_request_text}];
      assert.equal(name,"finish_fam_owner_request_triage");
      assert.equal(p.p_status,"plan_ready");
      assert.equal(p.p_plan.executor_task_key,null);
      plan=p.p_plan;return true;
    });
    assert.equal(outcome.plans,1);assert.equal(outcome.dispatched,0);
    const report=await call("get_boss_report",{request_id:id});
    assert.equal(report.lead_role,role);assert.equal(report.next_step,step);
    assert.equal(report.release_authorized,false);
  }
});

test("operations completion requires validated snapshot and both support checks",async()=>{
  const staff=["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]
    .map(role=>({role,queue_active:0,queue_completed_7d:2,queue_failed_7d:0,plans_7d:1}));
  const snapshot={version:1,role:"orchestrator",state:"observed",observed_at:"2026-12-17T10:00:00Z",
    queued:0,claimed:0,in_progress:0,failed_last_24h:0,expired_leases:0,oldest_queued_minutes:0,staff};
  const support={version:1,contract_valid:true,release_authorized:false,
    checked_at:"2026-12-17T10:01:00Z",roles:[{role:"safety",state:"catalog_checks_passed"},
      {role:"quality",state:"plan_contract_checked"}],
    security_checks:{protected_rpc_permissions:true,private_tables_rls_enabled:true,private_tables_no_client_grants:true},
    observations:{technical:null,operations:null,legal_topics:[]}};
  const report=async (operations_snapshot,support_review)=>createOwnerChatAdapter({ownerRpc:async()=>[
    {request_id:id,triage_status:"plan_ready",plan:{lead_role:"orchestrator",
      next_step:"inspect_aggregate_operations",support_roles:["safety","quality"],
      operations_snapshot,support_review}}]})("get_boss_report",{request_id:id});
  assert.equal((await report(snapshot,null)).operations_assessment.state,"awaiting_support");
  assert.equal((await report({...snapshot,staff:[]},support)).operations_assessment.state,"awaiting_evidence");
  assert.equal((await report(snapshot,{...support,release_authorized:true})).operations_assessment.state,"awaiting_support");
  const failed={...support,roles:[{role:"safety",state:"issues_found"},support.roles[1]],
    security_checks:{...support.security_checks,protected_rpc_permissions:false}};
  assert.equal((await report(snapshot,failed)).operations_assessment.state,"needs_review");
  const complete=(await report(snapshot,support)).operations_assessment;
  assert.equal(complete.state,"assessment_completed");
  assert.equal(complete.release_authorized,false);
  const empty={...snapshot,staff:staff.map(row=>({...row,queue_completed_7d:0,queue_failed_7d:0}))};
  assert.equal((await report(empty,support)).operations_assessment.state,"insufficient_data");
});

test("security and technical assessments distinguish evidence, review and release",async()=>{
 const time="2026-12-17T10:00:00Z";
 const security={version:1,role:"safety",state:"observed",observed_at:time,
   protected_rpc_permissions:true,private_tables_rls_enabled:true,private_tables_no_client_grants:true};
 const base={version:1,contract_valid:true,release_authorized:false,checked_at:time,
   security_checks:null,observations:{technical:null,operations:null,legal_topics:[]}};
 const securitySupport={...base,roles:[{role:"legal",state:"human_review_pending"},{role:"quality",state:"plan_contract_checked"}],
   observations:{...base.observations,legal_topics:["access_control"]}};
 const report=async plan=>(await createOwnerChatAdapter({ownerRpc:async()=>[
   {request_id:id,triage_status:"plan_ready",plan}]} )("get_boss_report",{request_id:id}));
 const sec={lead_role:"safety",next_step:"security_review",support_roles:["legal","quality"],
   security_snapshot:security,support_review:securitySupport};
 assert.equal((await report({...sec,security_snapshot:null})).security_assessment.state,"awaiting_evidence");
 assert.equal((await report({...sec,support_review:null})).security_assessment.state,"awaiting_support");
 assert.equal((await report({...sec,security_snapshot:{...security,private_tables_rls_enabled:false}})).security_assessment.state,"needs_review");
 const checked=(await report(sec)).security_assessment;
 assert.equal(checked.state,"catalog_checked"); assert.equal(checked.legal_review_pending,true);
 assert.equal(checked.release_authorized,false);
 const snapshot={version:1,role:"safety",state:"healthy",consecutive_issues:0,reasons:[],checked_at:time,request_issue_verified:false};
 const support={...base,roles:[{role:"technical",state:"aggregate_observed"},{role:"quality",state:"plan_contract_checked"},
   {role:"orchestrator",state:"routing_checked"}],
   observations:{...base.observations,technical:{state:"healthy",consecutive_issues:0,reasons:[]}}};
 const tech={lead_role:"safety",next_step:"confirm_technical_issue",support_roles:["technical","quality","orchestrator"],
   technical_snapshot:snapshot,support_review:support};
 const assess=async changes=>(await report({...tech,...changes})).technical_assessment;
 assert.equal((await assess({technical_snapshot:null})).state,"awaiting_evidence");
 assert.equal((await assess({support_review:{...support,release_authorized:true}})).state,"awaiting_support");
 assert.equal((await assess({support_review:{...support,contract_valid:false}})).state,"awaiting_support");
 assert.equal((await assess({technical_snapshot:{...snapshot,state:"stale"}})).state,"insufficient_data");
 const issue={state:"issue",consecutive_issues:1,reasons:["schedule"]};
 const signal=await assess({support_review:{...support,observations:{...support.observations,technical:issue}}});
 assert.equal(signal.state,"signal_for_review"); assert.equal(signal.request_issue_verified,false);
 const healthy=await assess({});
 assert.equal(healthy.state,"aggregate_checked"); assert.equal(healthy.release_authorized,false);
 assert.equal(healthy.request_issue_verified,false);
 assert.equal((await report({...tech,lead_role:"legal"})).technical_assessment,undefined);
});
