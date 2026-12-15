// Executable policy contract for the nine approved FAM staff roles.
// This decides eligibility only; it does not perform writes, grant new tokens,
// merge pull requests, deploy code, or read user records.
import { INSPECTOR_SIGNAL_CODES } from "./fam-governance-bridge.mjs";

const ROLES = Object.freeze({
  arbiter: ["monitor_deadlines", "propose_reassign", "resolve_task_conflict", "dispatch_queued_qwen_task"],
  inspector: ["check_regression", "assess_aggregate_efficiency", "enqueue_allowlisted_signal"],
  legal: ["provide_scoped_advisory", "escalate_legal_risk"],
  qwen: ["propose_code_change", "propose_product_improvement"],
  qa: ["add_synthetic_test", "reject_unverified_patch"],
  integrator: ["reconcile_pr", "propose_integration_order", "record_verified_lifecycle"],
  recruiter: ["assess_team_aggregate", "recommend_role_or_technology_change"],
  moderator: ["assess_moderation_aggregate", "recommend_moderation_improvement"],
  development_advisor: ["assess_product_aggregate", "propose_feature", "propose_ux_improvement"],
});

const SCOPES = new Set(["FAM_CURRENT", "FAM_RU", "SHARED"]);
const TASK_KEYS = new Set([
  "audit_frontend_runtime", "audit_client_resilience", "audit_accessibility", "audit_agent_infrastructure",
]);
const FAILURE_SOURCES = new Set(["github_actions", "worker_queue", "cron"]);
const SIGNAL_SOURCES = Object.freeze({
  ci_workflow_failure: "github_actions",
  worker_queue_failure: "worker_queue",
  worker_expired_lease: "worker_queue",
  qwen_repeated_failure: "github_actions",
  qwen_stuck_run: "github_actions",
  synthetic_ci_workflow_failure: "synthetic_test",
});
const FAILURE_KINDS = new Set(["workflow_failure", "worker_failure", "expired_lease", "cron_failure"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALWAYS_DENIED = new Set([
  "approve_own_change", "merge_pr", "deploy_production", "change_auth_or_roles",
  "grant_credentials", "read_student_data", "read_private_messages", "apply_legal_decision",
  "impose_user_sanction", "change_billing",
]);

export const STAFF_AUTHORITY_CONTRACT = Object.freeze(Object.fromEntries(
  Object.entries(ROLES).map(([role, actions]) => [role, Object.freeze({
    allowed_actions: Object.freeze([...actions]),
    denied_actions: Object.freeze([...ALWAYS_DENIED]),
    enforcement_status: role === "inspector"
      ? "runtime_gate_for_allowlisted_enqueue; other capabilities advisory"
      : role === "arbiter"
        ? "runtime_gate_for_queued_qwen_dispatch; other capabilities advisory"
        : "advisory_capability_contract_not_runtime_execution",
  })]),
));

const deny = (reason) => Object.freeze({ allowed: false, reason, effect: "none" });

export function authorizeStaffAction({ role, action, scope, evidence, now = Date.now() } = {}) {
  const capabilities = ROLES[role];
  if (!capabilities || typeof action !== "string") return deny("unknown_role_or_action");
  if (ALWAYS_DENIED.has(action) || !capabilities.includes(action)) return deny("outside_role_authority");
  if (!SCOPES.has(scope)) return deny("explicit_scope_required");

  if (action === "enqueue_allowlisted_signal") {
    const eventPattern = evidence?.source === "synthetic_test"
      ? /^(?:synthetic|runtime_smoke):[1-9][0-9]*$/
      : /^github:[1-9][0-9]*:[a-z_]{1,64}$/;
    const exactEvidence = evidence && Object.keys(evidence).sort().join(",") ===
      "confirmed,event_id,occurrences,signal_code,source,source_verified";
    if (scope !== "FAM_CURRENT") return deny("task_scope_not_enabled_for_enqueue");
    if (!exactEvidence || evidence.confirmed !== true || evidence.source_verified !== true ||
        !INSPECTOR_SIGNAL_CODES.includes(evidence.signal_code) ||
        SIGNAL_SOURCES[evidence.signal_code] !== evidence.source ||
        !eventPattern.test(evidence.event_id || "") ||
        !Number.isSafeInteger(evidence.occurrences) || evidence.occurrences < 1 || evidence.occurrences > 1000) {
      return deny("verified_allowlisted_signal_required");
    }
    return Object.freeze({ allowed: true, reason: "verified_allowlisted_signal", effect: "eligibility_only_for_bounded_queue_enqueue" });
  }

  if (action === "dispatch_queued_qwen_task") {
    const exactEvidence = evidence && Object.keys(evidence).sort().join(",") === "signal_code,task_created,task_id";
    if (scope !== "FAM_CURRENT") return deny("task_scope_not_enabled_for_dispatch");
    if (!exactEvidence || evidence.task_created !== true || !UUID.test(evidence.task_id || "") ||
        !INSPECTOR_SIGNAL_CODES.includes(evidence.signal_code)) {
      return deny("verified_allowlisted_queued_task_required");
    }
    return Object.freeze({ allowed: true, reason: "verified_allowlisted_queued_task", effect: "eligibility_only_for_qwen_dispatch" });
  }

  if (action !== "propose_reassign") {
    return Object.freeze({ allowed: true, reason: "allowlisted_role_action", effect: "recommendation_only_no_action" });
  }

  const sourceEvidenceValid = evidence?.source === "github_actions"
    ? evidence.kind === "workflow_failure" && Number.isSafeInteger(evidence.run_id) && evidence.run_id > 0
    : evidence?.source === "worker_queue"
      ? ["worker_failure", "expired_lease"].includes(evidence.kind) && UUID.test(evidence.event_id || "")
      : evidence?.source === "cron"
        ? evidence.kind === "cron_failure" && Number.isSafeInteger(evidence.run_id) && evidence.run_id > 0
        : false;
  if (!evidence || evidence.confirmed !== true || evidence.source_verified !== true ||
      !FAILURE_SOURCES.has(evidence.source) || !FAILURE_KINDS.has(evidence.kind) || !sourceEvidenceValid) {
    return deny("confirmed_failure_evidence_required");
  }
  if (scope !== "FAM_CURRENT") return deny("task_scope_not_enabled_for_reassignment");
  if (!TASK_KEYS.has(evidence.task_key)) return deny("task_type_not_allowlisted");
  if (!Number.isFinite(now) || !Number.isFinite(Date.parse(evidence.lease_expires_at || "")) ||
      Date.parse(evidence.lease_expires_at) > now) return deny("active_or_unverified_lease");
  if (!Number.isSafeInteger(evidence.attempt_count) || !Number.isSafeInteger(evidence.max_attempts) ||
      evidence.attempt_count < 0 || evidence.max_attempts < 1 || evidence.max_attempts > 2 ||
      evidence.attempt_count >= evidence.max_attempts) return deny("retry_budget_exhausted_or_invalid");
  if (evidence.duplicate_active !== false) return deny("duplicate_status_not_proven_clear");

  return Object.freeze({
    allowed: true,
    reason: "verified_bounded_retry_candidate",
    effect: "eligibility_only_no_queue_write",
  });
}

export function authorizeInspectorEnqueue(evidence, scope = "FAM_CURRENT") {
  return authorizeStaffAction({ role: "inspector", action: "enqueue_allowlisted_signal", scope, evidence });
}

export function authorizeBossQwenDispatch(enqueueResponse, signalCode, scope = "FAM_CURRENT") {
  const evidence = enqueueResponse && typeof enqueueResponse === "object"
    ? { task_created: enqueueResponse.task_created, task_id: enqueueResponse.task_id, signal_code: signalCode }
    : null;
  return authorizeStaffAction({ role: "arbiter", action: "dispatch_queued_qwen_task", scope, evidence });
}
