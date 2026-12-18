// Offline preflight only. Evidence metadata must be checked against its
// authoritative source by the operator. This tool cannot authorize deployment.
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { planMigrationRelease } from "./fam-release-migration-plan.mjs";

const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const RUN = /^[1-9][0-9]{0,19}$/;
export const STAFF_REQUIRED_CHECKS = Object.freeze([
  "FAM owner staff integration", "FAM agent governance", "FAM Qwen evidence replay",
  "FAM Qwen attempt fencing SQL", "FAM Development Advisor contract",
  "FAM Moderator aggregate SQL contract", "Moderation regression tests",
  "FAM legal publication source probe",
]);

export function assessStaffRelease({ candidateSha, ledger, files, evidence = {}, now = Date.now() }) {
  if (!SHA.test(candidateSha || "")) throw new Error("invalid_candidate_sha");
  const plan = planMigrationRelease(ledger, files);
  const blockers = [];
  if (plan.missing.length || plan.mismatched.length) blockers.push("migration_history_mismatch");
  // An old unapplied migration needs a separate recorded decision. The
  // reference is only a pointer for human verification, never an approval.
  const historicalReviews = Array.isArray(evidence.historical_reviews) ? evidence.historical_reviews : [];
  for (const version of plan.historical_pending) {
    const reviews = historicalReviews.filter(row => row?.version === version);
    if (reviews.length !== 1 || reviews[0].disposition !== "leave_unapplied" ||
        !RUN.test(String(reviews[0].decision_id ?? ""))) blockers.push("historical_migration_" + version);
  }
  const checks = Array.isArray(evidence.checks) ? evidence.checks : [];
  for (const name of STAFF_REQUIRED_CHECKS) {
    const matches = checks.filter(check => check?.name === name);
    if (matches.length !== 1 || matches[0].head_sha !== candidateSha ||
        matches[0].status !== "completed" || matches[0].conclusion !== "success" ||
        !RUN.test(String(matches[0].run_id ?? ""))) blockers.push("check_missing_or_unverified:" + name);
  }
  const backup = evidence.backup_restore;
  if (!backup || backup.scope !== "full" || !DIGEST.test(backup.sha256 || "") ||
      !RUN.test(String(backup.verification_run_id ?? "")) || backup.result !== "success" ||
      backup.project_ref !== "tfacqpljrvfpcrhdovbu" || backup.candidate_sha !== candidateSha ||
      !Number.isFinite(Date.parse(backup.backup_at)) || !Number.isFinite(Date.parse(backup.restored_at)) ||
      !Number.isFinite(Date.parse(evidence.reviewed_at)) ||
      Date.parse(evidence.reviewed_at) > now || now - Date.parse(evidence.reviewed_at) > 86400000 ||
      Date.parse(backup.backup_at) > Date.parse(backup.restored_at) ||
      Date.parse(backup.restored_at) > Date.parse(evidence.reviewed_at) ||
      Date.parse(evidence.reviewed_at) - Date.parse(backup.backup_at) > 86400000) {
    blockers.push("full_restore_evidence_missing");
  }
  if (evidence.qa_secret_configured !== true) blockers.push("qa_secret_configuration_unverified");
  return {
    candidate_sha: candidateSha, migration_plan: plan, blockers,
    evidence_complete: blockers.length === 0,
    deployment_authorized: false,
    note: "Evidence metadata requires independent verification and explicit owner approval.",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error("usage: node scripts/fam-staff-release-readiness.mjs <ledger.json> <evidence.json>");
    const ledger = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const evidence = JSON.parse(readFileSync(process.argv[3], "utf8"));
    const files = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter(file => file.endsWith(".sql"));
    const result = assessStaffRelease({ candidateSha: evidence.candidate_sha, ledger, files, evidence });
    console.log(JSON.stringify(result, null, 2));
    if (!result.evidence_complete) process.exitCode = 2;
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  }
}
