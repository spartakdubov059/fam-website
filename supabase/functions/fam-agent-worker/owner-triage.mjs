import { verifyOwnerPlan } from "./owner-plan-qa.mjs";
import { validateOwnerTaskRequest } from "../fam-owner-task-intake/policy.mjs";
import { canonicalOwnerCodeRequest } from "../fam-owner-task-intake/owner-code-templates.mjs";
import { buildDevelopmentAdvisor } from "../_shared/fam-development-advisor.mjs";
import { verifyDevelopmentAdvisory } from "../_shared/fam-development-advisory-qa.mjs";

const SYNTHETIC_ID = "00000000-0000-4000-8000-000000000001";
// Finite phrases only. The database independently maps these to canonical
// templates; no free text is authorized for model execution.
function isFixedOwnerCodeRequest(text) {
  return canonicalOwnerCodeRequest(text) !== null && !OWNER_HIGH_RISK.test(text);
}
const OWNER_HIGH_RISK = /(?:auth|авторизац|rls|модерац|роль|персональн|личн\s+данн|данн\s+учен|учащ|ученик|школьник|школьниц|реб[её]нок|дет(?:и|ей|ям|ьми)?|student|pupil|schoolchildren|children|child|контакт|contact\s+details|секрет|токен|парол|платеж|удалени|заблокир|санкци|sql|баз[аы]\s+данн|production|продакшн)/iu;
const ROUTES = Object.freeze([
  {
    match: /^(?:пожалуйста,?\s*)?(?:(?:провести|проведи) аудит доступности(?: интерфейса)?|(?:проверь|проверить|оцени|оценить) доступность(?: интерфейса)?|(?:сделай|сделать) аудит доступности(?: интерфейса)?|(?:проверь|проверить),?\s*(?:доступен ли|открывается ли) сайт(?: fam)?|(?:убедись|убедиться),?\s*что сайт(?: fam)? доступен|сайт(?: fam)? открывается ли)(?: сайта(?: fam)?)?[.!?]?$/i,
    lead_role: "technical",
    support_roles: ["quality", "safety"],
    next_step: "queue_fixed_qwen_audit",
    executor_task_key: "audit_accessibility",
    risk: "low",
    reason_code: "technical_issue",
  },
  {
    match: /^(?:пожалуйста,?\s*)?(?:(?:провести|проведи) аудит устойчивости загрузки объявлений|(?:проверь|проверить) устойчивость загрузки объявлений|(?:проверь|проверить) загрузку объявлений|(?:проверь|проверить),?\s*как загружаются объявления|(?:проверь|проверить),?\s*как загружается лента объявлений|(?:проверь|проверить),?\s*загружаются ли объявления|(?:посмотри|убедись),?\s*(?:что )?объявления загружаются)[.!?]?$/i,
    lead_role: "technical",
    support_roles: ["quality", "safety"],
    next_step: "queue_fixed_qwen_audit",
    executor_task_key: "audit_client_resilience",
    risk: "low",
    reason_code: "technical_issue",
  },
  {
    match: /^(?:пожалуйста,?\s*)?(?:(?:провести|проведи) аудит клиентских ошибок javascript|(?:проверь|проверить|посмотри|посмотреть) клиентские ошибки javascript|(?:проверь|проверить) обработку ошибок javascript(?: на стороне клиента)?|(?:проверь|проверить|посмотри|посмотреть) ошибки javascript в браузере|(?:проверь|проверить),?\s*есть ли клиентские ошибки javascript|(?:проверь|проверить) клиентские ошибки сайта)[.!?]?$/i,
    lead_role: "technical",
    support_roles: ["quality", "safety"],
    next_step: "queue_fixed_qwen_audit",
    executor_task_key: "audit_frontend_runtime",
    risk: "low",
    reason_code: "technical_issue",
  },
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
    match: /ошибк|сбой|не работает|не открыва|не груз|bug|broken/i,
    lead_role: "safety",
    support_roles: ["technical", "quality", "orchestrator"],
    next_step: "confirm_technical_issue",
    risk: "medium",
    reason_code: "technical_issue",
  },
  {
    match: isFixedOwnerCodeRequest,
    lead_role: "technical",
    support_roles: ["growth", "quality", "safety"],
    next_step: "queue_owner_ui_change",
    executor_task_key: "owner_code_request",
    risk: "low",
    reason_code: "product_improvement",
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
    // Team assessment reads the same scoped aggregate snapshot as the Boss.
    // No model, permissions change or new task is authorized by this route.
    match: /^(?:пожалуйста,?\s*)?(?:оцени|оценить|проанализируй|проанализировать)\s+(?:эффективность|работу)\s+(?:команды|сотрудников|агентов)(?:\s+штаба)?[.!?]?$/i,
    lead_role: "orchestrator",
    support_roles: ["safety", "quality"],
    next_step: "inspect_aggregate_operations",
    risk: "low",
    reason_code: "operations_scope",
  },
  {
    match: /^(?:пожалуйста,?\s*)?(?:покажи|показать|проверь|проверить|расскажи|рассказать)\s+(?:текущее\s+|текущую\s+)?(?:состояние\s+(?:штаба|команды|сотрудников\s+штаба)|состояние\s+агентов|сводку\s+по\s+сотрудникам|сводку\s+по\s+штабу)[.!?]?$/i,
    lead_role: "orchestrator",
    support_roles: ["safety", "quality"],
    next_step: "inspect_aggregate_operations",
    risk: "low",
    reason_code: "operations_scope",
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
    executor_task_key: null,
    risk,
    confidence: "low",
    reason_code: reasonCode,
  }),
});

/**
 * Creates a deterministic, rule-based route. Only allowlisted audits or a
 * one of three exact, pre-reviewed public-interface request templates can receive
 * an executor task key. Arbitrary owner text is never dispatched to Qwen.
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

  // The FAM_CURRENT worker must never dispatch a FAM_RU request into its queue.
  // The Russian environment needs its own inbox and executor before it can run work.
  if (validation.request.scope !== "FAM_CURRENT") {
    return clarification("no_allowlisted_route");
  }

  const text = validation.request.request_text;
  // Multiple explicit instructions need separate leases and independent results.
  // Never dispatch just the first matching route for a compound request.
  if (canonicalOwnerCodeRequest(text) === null && /(?:[;\n]|\s+(?:и|затем|потом|также)\s+)(?:\s*(?:проверь|проверить|исправь|исправить|добавь|добавить|оцени|оценить|покажи|показать|измени|изменить|проведи|провести)(?=\s|[,.!?;:]|$))/iu.test(text)) {
    return clarification("no_allowlisted_route");
  }
  for (const route of ROUTES) {
    if (!(typeof route.match === "function" ? route.match(text) : route.match.test(text))) continue;
    return Object.freeze({
      status: route.executor_task_key ? "task_queued" : "plan_ready",
      plan: Object.freeze({
        lead_role: route.lead_role,
        support_roles: Object.freeze([...route.support_roles]),
        next_step: route.next_step,
        risk: route.risk,
        confidence: "high",
        reason_code: route.reason_code,
        executor_task_key: route.executor_task_key ?? null,
      }),
    });
  }
  return clarification("no_allowlisted_route");
}

// A response can be lost after the database commits. Check the exact attempt
// and plan through a read-only RPC; never repeat a dispatch on uncertainty.
export async function saveOwnerTriageWithConfirmation(rpc, name, args, attempt, status, plan, evidence = null) {
  try {
    return await rpc(name, args);
  } catch (error) {
    if (error?.message !== "rpc_transport_unconfirmed" || !Number.isSafeInteger(attempt) ||
        attempt < 1 || attempt > 2) throw error;
    return await rpc("confirm_fam_owner_request_result", {
      p_request_id: args.p_request_id, p_worker_id: args.p_worker_id,
      p_attempt: attempt, p_status: status, p_plan: plan, p_evidence: evidence,
    }) === true;
  }
}

/** Claims at most three requests and persists an allowlisted plan with the same lease token. */
export async function processOwnerTriage(rpc, workerId = "fam-agent-worker-v1", { experimentalQwenApproved = false } = {}) {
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
  let dispatched = 0;
  let clarificationCount = 0;
  let unsaved = 0;
  // All leases start at claim time. Process the bounded batch concurrently
  // so slow advisory RPCs do not consume the next request's lease.
  const occurrences = new Map();
  for (const row of rows) {
    if (typeof row?.request_id === "string")
      occurrences.set(row.request_id, (occurrences.get(row.request_id) || 0) + 1);
  }
  await Promise.all(rows.map(async row => {
    if (!row || typeof row.request_id !== "string" || typeof row.lease_token !== "string" ||
        occurrences.get(row.request_id) !== 1) {
      unsaved++;
      return;
    }
    try {
      const request = { request_text: row.request_text, scope: row.scope };
      const proposed = triageOwnerRequest(request);
      // Do not persist or dispatch an invalid routing decision.
      verifyOwnerPlan(proposed, request);
      // Routing a request is not authorization to send it to the model queue.
      // The deployed worker does not opt in. A separately authorized experiment
      // can exercise the route in an isolated test.
      const result = proposed.status === "task_queued" && experimentalQwenApproved !== true
        ? clarification("qwen_approval_required", "low") : proposed;
      const finish = {
        p_request_id: row.request_id,
        p_worker_id: workerId,
        p_lease_token: row.lease_token,
        p_status: result.status,
        p_plan: result.plan,
      };
      let saved;
      if (result.status === "plan_ready" && result.plan.next_step === "prepare_safe_preview_options") {
        // The advisor receives only the privacy-banded snapshot, never the
        // owner request. A missing source remains explicitly unavailable.
        let evidence;
        try {
          const snapshots = await rpc("get_fam_development_advisor_snapshots", { p_days: 7 });
          const advice = buildDevelopmentAdvisor(snapshots);
          try {
            verifyDevelopmentAdvisory(snapshots, advice);
            evidence = { state: advice.state, latest_report_date: advice.latest_report_date,
              proposal_keys: advice.proposals.map(proposal => proposal.key),
              qa_status: advice.state === "no_data" ? "not_evaluated" : "passed" };
          } catch {
            evidence = { state: "unavailable", latest_report_date: null, proposal_keys: [], qa_status: "failed" };
          }
        } catch {
          evidence = { state: "unavailable", latest_report_date: null, proposal_keys: [], qa_status: "not_evaluated" };
        }
        const args = {
          p_request_id: finish.p_request_id, p_worker_id: finish.p_worker_id,
          p_lease_token: finish.p_lease_token, p_plan: finish.p_plan, p_evidence: evidence,
        };
        saved = await saveOwnerTriageWithConfirmation(rpc, "finish_fam_owner_development_advisory",
          args, row.attempt_count, result.status, result.plan, evidence);
      } else {
        saved = await saveOwnerTriageWithConfirmation(rpc, "finish_fam_owner_request_triage",
          finish, row.attempt_count, result.status, result.plan);
      }
      if (saved === true) {
        if (result.status === "plan_ready") plans++;
        else if (result.status === "task_queued") dispatched++;
        else clarificationCount++;
      } else {
        unsaved++;
      }
    } catch {
      unsaved++;
    }
  }));
  return Object.freeze({ claimed: rows.length, plans, dispatched, clarification: clarificationCount, unsaved });
}
