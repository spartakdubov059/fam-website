import { projectStaffVerifiedMemory } from "../_shared/fam-staff-verified-memory.mjs";
import { resolveOwnerInstruction } from "./owner-instruction-routing.mjs";
import { ownerLegalGuidance } from "../_shared/fam-legal-risk-options.mjs";
import { getDevelopmentBrief } from "../_shared/fam-development-advisor.mjs";
import { projectOwnerDailyDigest } from "./daily-digest.mjs";
import { buildTeamAdvice } from "../_shared/fam-team-advisor.mjs";
import { checkedTeamAdvice } from "../_shared/fam-team-advisor-qa.mjs";
// Transport-neutral adapter. It is not a public MCP endpoint or an auth provider.
// The server MUST inject an owner-session-bound RPC client, never a service-role client.
// No token, user identity, arbitrary SQL, or free-text request is accepted as a tool argument.
const commands = Object.freeze({
  audit_accessibility: "Провести аудит доступности интерфейса",
  audit_client_resilience: "Провести аудит устойчивости загрузки объявлений",
  audit_frontend_runtime: "Провести аудит клиентских ошибок JavaScript",
  add_feedback_button: "Добавь кнопку обратной связи на страницу проекта",
  fix_announcements_display: "Исправь отображение блока объявлений на сайте",
  assess_team: "Оцени эффективность сотрудников штаба",
  review_legal_scope: "Проверь юридический регламент",
  inspect_staff_status: "Покажи состояние штаба",
});
export const ownerCommandKeys = Object.freeze(Object.keys(commands));
const uuid = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const v4 = v => uuid(v) && v[14] === "4";
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const scopes = new Set(["FAM_CURRENT","FAM_RU"]);
const triageStates = new Set(["triage_pending","queued","pending","claimed","plan_ready","needs_clarification","task_queued","failed","blocked","paused"]);
const taskStates = new Set(["queued","claimed","in_progress","awaiting_approval","completed","failed","blocked","cancelled","expired"]);
const results = new Set(["no_patch","completion_unverified","patch_proposed","qa_passed","pr_created","owner_approved","owner_rejected","pr_closed","revision_changed","merged","postmerge_verified","failed","blocked"]);
const roles = new Set(["technical","quality","safety","legal","growth","orchestrator"]);
const steps = new Set(["queue_fixed_qwen_audit","queue_owner_ui_change","legal_advisory","security_review","confirm_technical_issue","prepare_safe_preview_options","inspect_aggregate_operations","ask_owner_to_clarify_or_split_request"]);
const legalTopics = new Set(["personal_data","access_control","external_processing","moderation","general_review"]);
function legalProjection(value, plan, status) {
  if (status !== "plan_ready" || plan.lead_role !== "legal" || plan.next_step !== "legal_advisory" ||
      !exact(value,["version","role","status","source_verification","release_authority","topics"]) ||
      value.version !== 1 || value.role !== "legal" || value.status !== "human_review_pending" ||
      value.source_verification !== "not_performed" || value.release_authority !== false ||
      !Array.isArray(value.topics) || !value.topics.length || value.topics.length > 4 ||
      new Set(value.topics).size !== value.topics.length || value.topics.some(topic => !legalTopics.has(topic))) return null;
  return Object.freeze({status:"human_review_pending",source_verification:"not_performed",
    topics:Object.freeze([...value.topics]),guidance:ownerLegalGuidance(value.topics),release_authorized:false});
}
const staffRoles = new Set(["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]);
const staffCounts = ["queue_active","queue_completed_7d","queue_failed_7d","plans_7d"];
function staffProjection(rows) {
  if (!Array.isArray(rows) || rows.length !== staffRoles.size ||
      new Set(rows.map(row => row?.role)).size !== staffRoles.size ||
      rows.some(row => !exact(row,["role",...staffCounts]) || !staffRoles.has(row.role) ||
        staffCounts.some(key => !Number.isSafeInteger(row[key]) || row[key]<0 || row[key]>999999999))) return null;
  return Object.freeze(rows.map(row => Object.freeze({role:row.role,
    ...Object.fromEntries(staffCounts.map(key=>[key,row[key]]))})));
}
function operationsProjection(value, plan, status) {
  const counts=["queued","claimed","in_progress","failed_last_24h","expired_leases","oldest_queued_minutes"];
  const hasStaff = value && Object.hasOwn(value,"staff");
  if(status!=="plan_ready" || plan.lead_role!=="orchestrator" || plan.next_step!=="inspect_aggregate_operations" ||
    !exact(value,["version","role","state","observed_at",...counts,...(hasStaff?["staff"]:[])]) || value.version!==1 ||
    value.role!=="orchestrator" || value.state!=="observed" || typeof value.observed_at!=="string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value.observed_at) ||
    !Number.isFinite(Date.parse(value.observed_at)) || counts.some(k=>!Number.isSafeInteger(value[k])||value[k]<0||value[k]>999999999)) return null;
  const staff = hasStaff ? staffProjection(value.staff) : null;
  if (hasStaff && !staff) return null;
  return Object.freeze({observed_at:value.observed_at,...Object.fromEntries(counts.map(k=>[k,value[k]])),
    ...(staff?{staff,team_advisory:checkedTeamAdvice(staff,buildTeamAdvice(staff),"weekly")}:{})});
}
function securityProjection(value, plan, status) {
  const checks=["protected_rpc_permissions","private_tables_rls_enabled","private_tables_no_client_grants"];
  if(status!=="plan_ready" || plan.lead_role!=="safety" || plan.next_step!=="security_review" ||
    !exact(value,["version","role","state","observed_at",...checks]) || value.version!==1 ||
    value.role!=="safety" || value.state!=="observed" || typeof value.observed_at!=="string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value.observed_at) ||
    !Number.isFinite(Date.parse(value.observed_at)) || checks.some(k=>typeof value[k]!=="boolean")) return null;
  return Object.freeze({observed_at:value.observed_at,...Object.fromEntries(checks.map(k=>[k,value[k]]))});
}
function technicalProjection(value, plan, status) {
  const states=new Set(["unobserved","stale","healthy","issue","repeated_issue"]);
  const reasons=new Set(["extensions","schedule","cron_execution","rpc_permissions"]);
  if(status!=="plan_ready" || plan.lead_role!=="safety" || plan.next_step!=="confirm_technical_issue" ||
    !exact(value,["version","role","state","consecutive_issues","reasons","checked_at","request_issue_verified"]) ||
    value.version!==1 || value.role!=="safety" || !states.has(value.state) || value.request_issue_verified!==false ||
    !Number.isSafeInteger(value.consecutive_issues) || value.consecutive_issues<0 || value.consecutive_issues>1000 ||
    !Array.isArray(value.reasons) || value.reasons.length>4 || new Set(value.reasons).size!==value.reasons.length ||
    value.reasons.some(r=>!reasons.has(r)) || typeof value.checked_at!=="string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value.checked_at) ||
    !Number.isFinite(Date.parse(value.checked_at)) ||
    (["healthy","unobserved"].includes(value.state) && (value.consecutive_issues!==0 || value.reasons.length!==0)) ||
    (value.state==="issue" && (value.consecutive_issues!==1 || !value.reasons.length)) ||
    (value.state==="repeated_issue" && (value.consecutive_issues<2 || !value.reasons.length))) return null;
  return Object.freeze({state:value.state,consecutive_issues:value.consecutive_issues,reasons:Object.freeze([...value.reasons]),
    checked_at:value.checked_at,request_issue_verified:false});
}
function developmentProjection(value, plan, status) {
  const states=new Set(["confirmed","checked_no_signal","partial_data","no_data","unavailable"]);
  const keys=new Set(["review_listing_discovery","review_idea_feedback_loop"]);
  const fields=["version","role","release_authority","state","latest_report_date","proposal_keys"];
  const qaStatus=value && Object.hasOwn(value,"qa_status") ? value.qa_status : "not_evaluated";
  if(status!=="plan_ready" || plan.lead_role!=="growth" || plan.next_step!=="prepare_safe_preview_options" ||
    !(exact(value,fields) || exact(value,[...fields,"qa_status"])) ||
    !["passed","failed","not_evaluated"].includes(qaStatus) ||
    (qaStatus==="failed" && value.state!=="unavailable") ||
    (qaStatus==="passed" && !["confirmed","checked_no_signal","partial_data"].includes(value.state)) ||
    value.version!==1 || value.role!=="growth" || value.release_authority!==false || !states.has(value.state) ||
    (value.latest_report_date!==null && (typeof value.latest_report_date!=="string" || !/^\d{4}-\d\d-\d\d$/.test(value.latest_report_date))) ||
    !Array.isArray(value.proposal_keys) || value.proposal_keys.length>2 || new Set(value.proposal_keys).size!==value.proposal_keys.length ||
    value.proposal_keys.some(k=>!keys.has(k)) || (value.state==="confirmed")!==(value.proposal_keys.length>0) ||
    (value.state==="confirmed" && value.latest_report_date===null)) return null;
  return Object.freeze({state:value.state,qa_status:qaStatus,latest_report_date:value.latest_report_date,proposal_keys:Object.freeze([...value.proposal_keys]),
    briefs:Object.freeze(value.proposal_keys.map(key=>Object.freeze({key,...getDevelopmentBrief(key)}))),release_authorized:false});
}
const deny = code => Object.freeze({ok:false,code});
const pick = (set, value) => set.has(value) ? value : null;
function supportProjection(value, plan, status) {
  const states = {safety:["catalog_checks_passed","issues_found"],quality:["plan_contract_checked"],
    legal:["human_review_pending"],technical:["aggregate_observed","observation_unavailable"],orchestrator:["routing_checked"]};
  const checks = ["protected_rpc_permissions","private_tables_rls_enabled","private_tables_no_client_grants"];
  if (status!=="plan_ready" || !exact(value,["version","contract_valid","roles","security_checks","observations","release_authorized","checked_at"]) ||
      value.version!==1 || typeof value.contract_valid!=="boolean" || value.release_authorized!==false ||
      typeof value.checked_at!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value.checked_at) ||
      !Number.isFinite(Date.parse(value.checked_at)) || !Array.isArray(value.roles) || value.roles.length>3) return null;
  const expected = value.contract_valid && Array.isArray(plan.support_roles)
    ? plan.support_roles.filter(role=>role!==plan.lead_role) : [];
  if (value.roles.length!==expected.length || new Set(expected).size!==expected.length ||
      value.roles.some((r,i)=>!exact(r,["role","state"]) || r.role!==expected[i] ||
        !Object.hasOwn(states,r.role) || !states[r.role].includes(r.state))) return null;
  const hasSafety = expected.includes("safety");
  if (hasSafety ? !exact(value.security_checks,checks) || checks.some(k=>typeof value.security_checks[k]!=="boolean") :
      value.security_checks!==null) return null;
  if (hasSafety && (value.roles.find(r=>r.role==="safety").state==="catalog_checks_passed") !==
      checks.every(k=>value.security_checks[k]===true)) return null;
  const o=value.observations, metrics=["queued","claimed","in_progress","failed_last_24h","expired_leases","oldest_queued_minutes"];
  const reasons=new Set(["extensions","schedule","cron_execution","rpc_permissions"]);
  if (!exact(o,["technical","operations","legal_topics"]) || !Array.isArray(o.legal_topics) ||
      o.legal_topics.length>1 || o.legal_topics.some(t=>!["access_control","general_review"].includes(t)) ||
      (expected.includes("legal") !== (o.legal_topics.length===1)) ||
      (!expected.includes("technical") && o.technical!==null) ||
      (!expected.includes("orchestrator") && o.operations!==null)) return null;
  if (o.technical!==null && (!exact(o.technical,["state","consecutive_issues","reasons"]) ||
      !["unobserved","stale","healthy","issue","repeated_issue"].includes(o.technical.state) ||
      !Number.isSafeInteger(o.technical.consecutive_issues) || o.technical.consecutive_issues<0 || o.technical.consecutive_issues>1000 ||
      !Array.isArray(o.technical.reasons) || o.technical.reasons.length>4 ||
      new Set(o.technical.reasons).size!==o.technical.reasons.length || o.technical.reasons.some(r=>!reasons.has(r)))) return null;
  if (o.operations!==null && (!exact(o.operations,metrics) ||
      metrics.some(k=>!Number.isSafeInteger(o.operations[k]) || o.operations[k]<0 || o.operations[k]>999999999))) return null;
  if (expected.includes("technical") && (value.roles.find(r=>r.role==="technical").state==="aggregate_observed") !==
      (o.technical!==null && o.technical.state!=="unobserved")) return null;
  return Object.freeze({...value,roles:Object.freeze(value.roles.map(r=>Object.freeze({...r}))),
    security_checks:hasSafety?Object.freeze({...value.security_checks}):null,
    observations:Object.freeze({...o,legal_topics:Object.freeze([...o.legal_topics]),
      ...(o.legal_topics.length?{legal_guidance:ownerLegalGuidance(o.legal_topics)}:{}),
      technical:o.technical?Object.freeze({...o.technical,reasons:Object.freeze([...o.technical.reasons])}):null,
      operations:o.operations?Object.freeze({...o.operations}):null})});
}
// This is an assessment of the saved aggregate snapshot, never a site fix,
// code QA result, or release approval. Legacy or incomplete evidence stays pending.
function operationsAssessment(operations, support) {
  if (!operations?.staff) return Object.freeze({state:"awaiting_evidence",release_authorized:false});
  if (!support) return Object.freeze({state:"awaiting_support",release_authorized:false});
  if (!support.contract_valid || support.roles.some(item =>
      (item.role==="safety" && item.state!=="catalog_checks_passed") ||
      (item.role==="quality" && item.state!=="plan_contract_checked")) ||
      !["safety","quality"].every(role=>support.roles.some(item=>item.role===role))) {
    return Object.freeze({state:"needs_review",release_authorized:false});
  }
  if (operations.team_advisory.state==="no_data") {
    return Object.freeze({state:"insufficient_data",release_authorized:false});
  }
  return Object.freeze({state:"assessment_completed",observed_at:operations.observed_at,
    checked_at:support.checked_at,release_authorized:false});
}
// A completed catalog check is scoped to the saved snapshot. It never
// establishes legal approval, remediation, or permission to release.
function securityAssessment(snapshot, support) {
  const result = state => Object.freeze({state,legal_review_pending:true,release_authorized:false});
  if (!snapshot) return result("awaiting_evidence");
  if (!support) return result("awaiting_support");
  if (!support.contract_valid ||
      !support.roles.some(r=>r.role==="quality" && r.state==="plan_contract_checked") ||
      !support.roles.some(r=>r.role==="legal" && r.state==="human_review_pending") ||
      ![snapshot.protected_rpc_permissions,snapshot.private_tables_rls_enabled,
        snapshot.private_tables_no_client_grants].every(Boolean)) return result("needs_review");
  return Object.freeze({...result("catalog_checked"),observed_at:snapshot.observed_at,checked_at:support.checked_at});
}
function technicalAssessment(snapshot, support) {
  const result = state => Object.freeze({state,request_issue_verified:false,release_authorized:false});
  if (!snapshot) return result("awaiting_evidence");
  if (!support) return result("awaiting_support");
  if (!support.contract_valid ||
      !support.roles.some(r=>r.role==="quality" && r.state==="plan_contract_checked") ||
      !support.roles.some(r=>r.role==="orchestrator" && r.state==="routing_checked")) return result("needs_review");
  const technical=support.roles.find(r=>r.role==="technical");
  const observation=support.observations.technical;
  if (!technical || technical.state!=="aggregate_observed" || !observation ||
      ["unobserved","stale"].includes(snapshot.state) || ["unobserved","stale"].includes(observation.state))
    return result("insufficient_data");
  if (["issue","repeated_issue"].includes(snapshot.state) || ["issue","repeated_issue"].includes(observation.state))
    return result("signal_for_review");
  return Object.freeze({...result("aggregate_checked"),checked_at:support.checked_at});
}
export function createOwnerChatAdapter({ ownerRpc } = {}) {
  if(typeof ownerRpc !== "function") throw Error("owner_session_rpc_required");
  return async function call(operation, args) {
    // All operations share the existing owner queue; never make local fallback writes.
    try {
      if(operation==="get_daily_report") {
        if(!exact(args,[])) return deny("invalid_report_request");
        const digest=projectOwnerDailyDigest(await ownerRpc("get_fam_owner_daily_digest",{}));
        return digest ? Object.freeze({ok:true,digest}) : deny("daily_report_unverified");
      }
      if(operation === "submit_instruction") {
        if(!exact(args,["instruction","scope","idempotency_key"]) ||
          args.scope!=="FAM_CURRENT" || !v4(args.idempotency_key)) return deny("invalid_command");
        const command=resolveOwnerInstruction(args.instruction);
        if(!command) return deny("instruction_needs_clarification");
        args={command,scope:args.scope,idempotency_key:args.idempotency_key};
        operation="submit_task";
      }
      if(operation === "submit_task") {
        if(!exact(args,["command","scope","idempotency_key"]) || !Object.hasOwn(commands,args.command) ||
          args.scope!=="FAM_CURRENT" || !v4(args.idempotency_key)) return deny("invalid_command");
        const rows=await ownerRpc("submit_fam_owner_request",{p_idempotency_key:args.idempotency_key,p_scope:args.scope,p_request_text:commands[args.command]});
        const row=Array.isArray(rows)&&rows.length===1 ? rows[0] : null;
        if(!uuid(row?.request_id)||row.request_status!=="triage_pending"||typeof row.inserted!=="boolean") return deny("receipt_unverified");
        return Object.freeze({ok:true,request_id:row.request_id,status:"triage_pending",duplicate:!row.inserted,execution_verified:false});
      }
      if(operation === "get_task" || operation === "get_boss_report") {
        if(!exact(args,["request_id"]) || !uuid(args.request_id)) return deny("invalid_request_id");
        const rows=await ownerRpc("get_fam_owner_request_triage",{p_request_id:args.request_id});
        if(Array.isArray(rows)&&rows.length===0) return deny("not_found_or_not_yet_triaged");
        const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
        if(!row||row.request_id!==args.request_id||!triageStates.has(row.triage_status))return deny("status_unverified");
        if(row.task_id!=null&&!uuid(row.task_id))return deny("status_unverified");
        if(row.task_status!=null&&!taskStates.has(row.task_status))return deny("status_unverified");
        if(row.pr_number!=null&&(!Number.isSafeInteger(row.pr_number)||row.pr_number<1||row.pr_number>99999999))return deny("status_unverified");
        if (["pr_created","owner_approved","owner_rejected","pr_closed","revision_changed","merged","postmerge_verified"].includes(row.task_result) && row.pr_number == null) return deny("status_unverified");
        const plan=row.plan && typeof row.plan==="object"?row.plan:{};
        const operations=operationsProjection(plan.operations_snapshot,plan,row.triage_status);
        const security=securityProjection(plan.security_snapshot,plan,row.triage_status);
        const technical=technicalProjection(plan.technical_snapshot,plan,row.triage_status);
        const support=plan.support_review?supportProjection(plan.support_review,plan,row.triage_status):null;
        const isOperations=row.triage_status==="plan_ready" && plan.lead_role==="orchestrator" &&
          plan.next_step==="inspect_aggregate_operations";
        // Explicit projection; never pass arbitrary result summaries, raw request text, or backend errors to chat.
        return Object.freeze({ok:true,request_id:row.request_id,triage_status:row.triage_status,
          blocking_reason:row.triage_status==="needs_clarification" && plan.reason_code==="qwen_approval_required"
            ? "qwen_approval_required" : null,
          task_id:row.task_id??null,task_status:row.task_status??null,task_result:pick(results,row.task_result),
          pr_number:["pr_created","owner_approved","owner_rejected","pr_closed","revision_changed","merged","postmerge_verified"].includes(row.task_result)?(row.pr_number??null):null,
          pr_url:["pr_created","owner_approved","owner_rejected","pr_closed","revision_changed","merged","postmerge_verified"].includes(row.task_result)&&row.pr_number!=null?`https://github.com/spartakdubov059/fam-website/pull/${row.pr_number}`:null,
          lead_role:pick(roles,plan.lead_role),next_step:pick(steps,plan.next_step),
          legal_advisory:legalProjection(plan.legal_advisory,plan,row.triage_status),
          operations_snapshot:operations,
          ...(isOperations ? {operations_assessment:operationsAssessment(operations,support),
            verified_technical_memory:projectStaffVerifiedMemory(plan.verified_memory)} : {}),
          security_snapshot:security,
          technical_snapshot:technical,
          ...(row.triage_status==="plan_ready" && plan.lead_role==="safety" && plan.next_step==="security_review"
            ? {security_assessment:securityAssessment(security,support)} : {}),
          ...(row.triage_status==="plan_ready" && plan.lead_role==="safety" && plan.next_step==="confirm_technical_issue"
            ? {technical_assessment:technicalAssessment(technical,support)} : {}),
          development_advisory:developmentProjection(plan.development_advisory,plan,row.triage_status),
          ...(plan.support_review ? {support_review:support} : {}),
          ...(row.triage_status==="plan_ready" && plan.support_failure?.code==="support_check_failed" &&
            plan.support_failure?.attempts===2 ? {support_failure:"support_check_failed"} : {}),
          evidence:"owner_scoped_queue_status",release_authorized:false});
      }
      if(operation==="history"){
        if(!exact(args,["limit"])||!Number.isInteger(args.limit)||args.limit<1||args.limit>20)return deny("invalid_history_limit");
        const rows=await ownerRpc("list_fam_owner_chat_requests",{p_limit:args.limit});
        if(!Array.isArray(rows)||rows.length>args.limit)return deny("history_unverified");
        const seen=new Set(), items=[];
        for(const row of rows){
          if(!uuid(row?.request_id)||seen.has(row.request_id)||!scopes.has(row.scope)||!triageStates.has(row.triage_status)||
            (row.task_id!=null&&!uuid(row.task_id))||(row.task_status!=null&&!taskStates.has(row.task_status))||
            !["low","normal","high"].includes(row.priority)||!Number.isInteger(row.control_version)||row.control_version<0||row.control_version>1000)return deny("history_unverified");
          seen.add(row.request_id);
          items.push(Object.freeze({request_id:row.request_id,scope:row.scope,triage_status:row.triage_status,
            task_id:row.task_id??null,task_status:row.task_status??null,priority:row.priority,control_version:row.control_version}));
        }
        return Object.freeze({ok:true,items:Object.freeze(items),limit:args.limit});
      }
      if(["pause_task","resume_task","change_priority"].includes(operation)){
        const keys=operation==="change_priority"?["request_id","operation_id","expected_version","priority"]:["request_id","operation_id","expected_version"];
        if(!exact(args,keys)||!uuid(args.request_id)||!v4(args.operation_id)||!Number.isInteger(args.expected_version)||args.expected_version<0||args.expected_version>999||
          (operation==="change_priority"&&!["low","normal","high"].includes(args.priority)))return deny("invalid_control");
        const op=operation==="pause_task"?"pause":operation==="resume_task"?"resume":"priority_"+args.priority;
        const rows=await ownerRpc("control_fam_owner_chat_request",{p_request_id:args.request_id,p_operation_id:args.operation_id,p_expected_version:args.expected_version,p_operation:op});
        if(Array.isArray(rows)&&rows.length===0)return deny("control_not_applied_refresh_history");
        const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
        if(!row||row.request_id!==args.request_id||!triageStates.has(row.triage_status)||!["low","normal","high"].includes(row.priority)||
          !Number.isInteger(row.control_version)||row.control_version<args.expected_version+1||row.control_version>1000||typeof row.duplicate!=="boolean")return deny("control_receipt_unverified");
        if(!row.duplicate&&(row.control_version!==args.expected_version+1||
          (operation==="pause_task"&&row.triage_status!=="paused")||
          (operation==="resume_task"&&row.triage_status!=="queued")||
          (operation==="change_priority"&&row.priority!==args.priority)))return deny("control_receipt_unverified");
        return Object.freeze({ok:true,request_id:row.request_id,triage_status:row.triage_status,priority:row.priority,
          control_version:row.control_version,duplicate:row.duplicate,release_authorized:false});
      }
      return deny("operation_not_enabled");
    } catch { return deny("owner_rpc_unconfirmed"); }
  };
}
