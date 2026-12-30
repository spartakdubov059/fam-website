import { canonicalOwnerCodeRequest } from "../fam-owner-task-intake/owner-code-templates.mjs";

// A separate, closed contract for routing decisions. This checks the proposed
// plan, not code quality, legal compliance, owner approval, or deployment.
const contracts = Object.freeze({
  queue_fixed_qwen_audit: [
    ["task_queued","technical",["quality","safety"],"low","technical_issue","audit_accessibility"],
    ["task_queued","technical",["quality","safety"],"low","technical_issue","audit_client_resilience"],
    ["task_queued","technical",["quality","safety"],"low","technical_issue","audit_frontend_runtime"],
  ],
  queue_owner_ui_change: [
    ["task_queued","technical",["growth","quality","safety"],"low","product_improvement","owner_code_request"],
  ],
  legal_advisory: [["plan_ready","legal",["safety","quality"],"high","legal_scope",null]],
  security_review: [["plan_ready","safety",["legal","quality"],"high","security_scope",null]],
  confirm_technical_issue: [["plan_ready","safety",["technical","quality","orchestrator"],"medium","technical_issue",null]],
  prepare_safe_preview_options: [["plan_ready","growth",["technical","quality","legal"],"low","product_improvement",null]],
  inspect_aggregate_operations: [
    ["plan_ready","orchestrator",["safety","quality"],"low","operations_scope",null],
    ["plan_ready","orchestrator",["safety","quality","orchestrator"],"low","operations_scope",null],
  ],
});
const fields = ["lead_role","support_roles","next_step","executor_task_key","risk","confidence","reason_code"];
const reasons = new Set(["request_shape_invalid","privacy_review_required","request_contract_invalid","no_allowlisted_route"]);
const sameList = (a,b) => Array.isArray(a) && a.length === b.length && a.every((v,i)=>v===b[i]);

export function verifyOwnerPlan(result, request) {
  const fail = () => { throw new Error("owner_plan_qa_failed"); };
  const p = result?.plan;
  if (!p || typeof p !== "object" || Array.isArray(p) ||
      Object.keys(p).length !== fields.length || !fields.every(k=>Object.hasOwn(p,k))) fail();
  if (result.status === "needs_clarification") {
    if (p.lead_role !== "orchestrator" || !sameList(p.support_roles,[]) ||
        p.next_step !== "ask_owner_to_clarify_or_split_request" || p.executor_task_key !== null ||
        !["medium","high"].includes(p.risk) || p.confidence !== "low" || !reasons.has(p.reason_code)) fail();
    return true;
  }
  if (typeof request?.request_text !== "string" || request.scope !== "FAM_CURRENT" ||
      !Object.hasOwn(contracts,p.next_step) || p.confidence !== "high") fail();
  const match = contracts[p.next_step].some(([status,lead,roles,risk,reason,executor]) =>
    result.status === status && p.lead_role === lead && sameList(p.support_roles,roles) &&
    p.risk === risk && p.reason_code === reason && p.executor_task_key === executor);
  if (!match) fail();
  if (p.next_step === "queue_owner_ui_change" && !canonicalOwnerCodeRequest(request.request_text)) fail();
  // Fixed audits must refer to the matching subject, even if a router
  // accidentally selects another valid executor key.
  if (p.next_step === "queue_fixed_qwen_audit") {
    const subject = {
      audit_accessibility: /доступност|доступен ли|открывается ли|сайт.*доступен/iu,
      audit_client_resilience: /объявлен/iu,
      audit_frontend_runtime: /javascript|клиентск/iu,
    }[p.executor_task_key];
    if (!subject?.test(request.request_text)) fail();
  }
  return true;
}
