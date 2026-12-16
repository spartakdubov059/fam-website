import { buildLegalConsultation } from "./fam-legal-consultation.mjs";

// Only identifiers accepted by the current FAM_CURRENT coder bridge.
// No task text, user data or external requests enter this consultation.
const TASK_KEYS = new Set([
  "audit_frontend_runtime", "audit_client_resilience",
  "audit_accessibility", "audit_agent_infrastructure",
]);

export function buildTaskLegalGuidance({ taskKey, revision } = {}) {
  if (!TASK_KEYS.has(taskKey)) throw new Error("Unrecognized legal preflight task key.");
  const consultation = buildLegalConsultation({
    scope: "FAM_CURRENT", branch: "main", revision, taskKey,
  });
  return Object.freeze({
    schema_version: 1,
    role: "LEGAL",
    scope: consultation.scope,
    revision: consultation.revision,
    task_key: taskKey,
    status: consultation.status,
    risk_categories: consultation.risk_categories,
    human_review_required: consultation.human_review_required,
    source_verification: consultation.source_verification.status,
    release_authority: false,
    alternatives: consultation.risk_options,
    qa_acceptance_checks: consultation.qwen_guidance.qa_acceptance_checks,
  });
}
