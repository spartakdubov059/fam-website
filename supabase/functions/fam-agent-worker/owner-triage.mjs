import { validateOwnerTaskRequest } from "../fam-owner-task-intake/policy.mjs";

const SYNTHETIC_ID = "00000000-0000-4000-8000-000000000001";
const ROUTES = Object.freeze([
  {
    match: /юрид|закон|правов|privacy|персональн|соглас|политик|регламент/i,
    lead_role: "legal",
    support_roles: ["safety", "quality"],
    next_step: "legal_advisory",
    risk: "high",
    reason_code: "legal_scope",
  },
  {
    match: /безопас|security|уязвим|auth|rls|доступ|секрет|токен/i,
    lead_role: "safety",
    support_roles: ["legal", "quality"],
    next_step: "security_review",
    risk: "high",
    reason_code: "security_scope",
  },
  {
    match: /ошибк|сбой|не работает|не открыва|не груз|bug|broken|исправ/i,
    lead_role: "safety",
    support_roles: ["technical", "quality", "orchestrator"],
    next_step: "confirm_technical_issue",
    risk: "medium",
    reason_code: "technical_issue",
  },
  {
    match: /новогод|зимн|дизайн|оформлен|вариант|макет|preview|интерфейс|новая функция|новую функцию/i,
    lead_role: "growth",
    support_roles: ["technical", "quality", "legal"],
    next_step: "prepare_safe_preview_options",
    risk: "low",
    reason_code: "product_improvement",
  },
  {
    match: /отчет|метрик|cron|очеред|worker|работник|расписан|нагрузк/i,
    lead_role: "orchestrator",
    support_roles: ["safety", "quality", "orchestrator"],
    next_step: "inspect_aggregate_operations",
    risk: "low",
    reason_code: "operations_scope",
  },
]);

const clarification = (reasonCode, risk = "medium") => Object.freeze({
  status: "needs_clarification",
  plan: Object.freeze({
    lead_role: "orchestrator",
    support_roles: Object.freeze([]),
    next_step: "ask_owner_to_clarify_or_split_request",
    risk,
    confidence: "low",
    reason_code: reasonCode,
  }),
});

/**
 * Creates a deterministic, rule-based routing suggestion. It never echoes the
 * request, evaluates it with an LLM, runs code, or dispatches another agent.
 */
export function triageOwnerRequest(request) {
  if (!request || typeof request !== "object" || typeof request.request_text !== "string") {
    return clarification("request_shape_invalid");
  }
  const validation = validateOwnerTaskRequest({
    request_text: request.request_text,
    scope: request.scope,
    idempotency_key: SYNTHETIC_ID,
  });
  if (!validation.accepted) {
    const reasonCode = validation.code === "owner_text_requires_redaction" ||
      validation.code === "sensitive_data_request_not_allowed"
      ? "privacy_review_required"
      : "request_contract_invalid";
    return clarification(reasonCode, "high");
  }

  const text = validation.request.request_text;
  for (const route of ROUTES) {
    if (!route.match.test(text)) continue;
    return Object.freeze({
      status: "plan_ready",
      plan: Object.freeze({
        lead_role: route.lead_role,
        support_roles: Object.freeze([...route.support_roles]),
        next_step: route.next_step,
        risk: route.risk,
        confidence: "high",
        reason_code: route.reason_code,
      }),
    });
  }
  return clarification("no_allowlisted_route");
}

/** Claims at most three requests and persists only allowlisted plans with the same lease token. */
export async function processOwnerTriage(rpc, workerId = "fam-agent-worker-v1") {
  if (typeof rpc !== "function" || workerId !== "fam-agent-worker-v1") {
    throw new Error("owner_triage_worker_invalid");
  }
  const rows = await rpc("claim_fam_owner_request_triage", {
    p_worker_id: workerId,
    p_limit: 3,
    p_lease_seconds: 120,
  });
  if (!Array.isArray(rows) || rows.length > 3) throw new Error("invalid_owner_triage_response");
  let plans = 0;
  let clarification = 0;
  let unsaved = 0;
  for (const row of rows) {
    if (!row || typeof row.request_id !== "string" || typeof row.lease_token !== "string") {
      unsaved++;
      continue;
    }
    try {
      const result = triageOwnerRequest({ request_text: row.request_text, scope: row.scope });
      const saved = await rpc("finish_fam_owner_request_triage", {
        p_request_id: row.request_id,
        p_worker_id: workerId,
        p_lease_token: row.lease_token,
        p_status: result.status,
        p_plan: result.plan,
      });
      if (saved === true) {
        if (result.status === "plan_ready") plans++;
        else clarification++;
      } else {
        unsaved++;
      }
    } catch {
      unsaved++;
    }
  }
  return Object.freeze({ claimed: rows.length, plans, clarification, unsaved });
}
