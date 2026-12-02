// Transport-neutral adapter. It is not a public MCP endpoint or an auth provider.
// The server MUST inject an owner-session-bound RPC client, never a service-role client.
// No token, user identity, arbitrary SQL, or free-text request is accepted as a tool argument.
const commands = Object.freeze({
  audit_accessibility: "Провести аудит доступности интерфейса",
  audit_client_resilience: "Провести аудит устойчивости загрузки объявлений",
  audit_frontend_runtime: "Провести аудит клиентских ошибок JavaScript",
});
const uuid = v => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const v4 = v => uuid(v) && v[14] === "4";
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const scopes = new Set(["FAM_CURRENT","FAM_RU"]);
const triageStates = new Set(["triage_pending","queued","pending","claimed","plan_ready","needs_clarification","task_queued","failed","blocked"]);
const taskStates = new Set(["queued","claimed","in_progress","completed","failed","blocked","cancelled","expired"]);
const results = new Set(["no_patch","patch_proposed","failed","blocked"]);
const roles = new Set(["technical","quality","safety","legal","growth","orchestrator"]);
const steps = new Set(["queue_fixed_qwen_audit","legal_advisory","security_review","confirm_technical_issue","prepare_safe_preview_options","inspect_aggregate_operations","ask_owner_to_clarify_or_split_request"]);
const deny = code => Object.freeze({ok:false,code});
const pick = (set, value) => set.has(value) ? value : null;
export function createOwnerChatAdapter({ ownerRpc } = {}) {
  if(typeof ownerRpc !== "function") throw Error("owner_session_rpc_required");
  return async function call(operation, args) {
    // All operations share the existing owner queue; never make local fallback writes.
    try {
      if(operation === "submit_task") {
        if(!exact(args,["command","scope","idempotency_key"]) || !Object.hasOwn(commands,args.command) ||
          !scopes.has(args.scope) || !v4(args.idempotency_key)) return deny("invalid_command");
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
        const plan=row.plan && typeof row.plan==="object"?row.plan:{};
        // Explicit projection; never pass arbitrary result summaries, raw request text, or backend errors to chat.
        return Object.freeze({ok:true,request_id:row.request_id,triage_status:row.triage_status,
          task_id:row.task_id??null,task_status:row.task_status??null,task_result:pick(results,row.task_result),
          lead_role:pick(roles,plan.lead_role),next_step:pick(steps,plan.next_step),
          evidence:"owner_scoped_queue_status",release_authorized:false});
      }
      return deny("operation_not_enabled");
    } catch { return deny("owner_rpc_unconfirmed"); }
  };
}
