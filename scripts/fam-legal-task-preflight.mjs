import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildLegalConsultation } from "./fam-legal-consultation.mjs";

// Only identifiers accepted by the current FAM_CURRENT coder bridge.
// No task text, user data or external requests enter this consultation.
const TASK_KEYS = new Set([
  "audit_frontend_runtime", "audit_client_resilience",
  "audit_accessibility", "audit_agent_infrastructure", "owner_code_request",
]);

export function isLegalTaskKey(value) {
  return TASK_KEYS.has(value);
}

export function buildTaskLegalGuidance({ taskKey, revision } = {}) {
  if (!isLegalTaskKey(taskKey)) throw new Error("Unrecognized legal preflight task key.");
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

// Emit only a fixed status to Actions. No request text or legal opinion is logged.
export function legalEvidenceMarker(guidance) {
  if (guidance?.role !== "LEGAL" || guidance.scope !== "FAM_CURRENT" ||
      guidance.release_authority !== false || guidance.source_verification !== "not_performed") {
    throw new Error("Invalid legal advisory evidence.");
  }
  if (guidance.status === "advisory_review_pending") return "advisory_review_pending";
  if (guidance.status === "no_trigger_detected_not_legal_approval") return "no_trigger_detected_not_legal_approval";
  throw new Error("Unrecognized legal advisory status.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const status = legalEvidenceMarker(buildTaskLegalGuidance({ taskKey: process.env.FAM_TASK_KEY, revision }));
  if (!process.env.GITHUB_OUTPUT) throw new Error("GitHub output is required.");
  appendFileSync(process.env.GITHUB_OUTPUT, "status=" + status + "\n");
}
