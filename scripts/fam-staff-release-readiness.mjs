// Offline preflight only. Evidence metadata must be checked against its
// authoritative source by the operator. This tool cannot authorize deployment.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildStaffMigrationBundle } from "./fam-staff-migration-bundle.mjs";
import { pathToFileURL } from "node:url";
import { planMigrationRelease } from "./fam-release-migration-plan.mjs";

const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const RUN = /^[1-9][0-9]{0,19}$/;
export const STAFF_REQUIRED_CHECKS = Object.freeze([
  "FAM owner staff integration", "FAM agent governance", "FAM Qwen evidence replay",
  "FAM Qwen attempt fencing SQL", "FAM Development Advisor contract",
  "FAM Moderator aggregate SQL contract", "Moderation regression tests",
  "FAM legal publication source probe", "Staff and runtime compatibility",
  "Staff scenario rehearsal", "FAM Qwen coding regression",
  "Llama runtime guard",
]);

export function assessStaffRelease({ candidateSha, ledger, files, manifest, readSql, evidence = {} }) {
  if (!SHA.test(candidateSha || "")) throw new Error("invalid_candidate_sha");
  const plan = planMigrationRelease(ledger, files);
  const blockers = [];
  let migrationBundleVerified = false;
  try {
    buildStaffMigrationBundle({ candidateSha, ledger, files, manifest, readSql });
    migrationBundleVerified = true;
  } catch {
    blockers.push("migration_bundle_unverified");
  }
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
  // A single "full" label cannot prove that Auth, Storage and the function
  // configuration were actually recovered. Require separate restore results.
  const scopes = ["schema", "table_data", "auth", "storage", "edge_configuration"];
  if (!backup || backup.scope !== "full" || !DIGEST.test(backup.sha256 || "") ||
      !RUN.test(String(backup.verification_run_id ?? "")) || backup.result !== "success" ||
      backup.candidate_sha !== candidateSha || backup.environment !== "production_backup_isolated_restore") {
    blockers.push("full_restore_evidence_missing");
  }
  for (const scope of scopes) {
    const rows = Array.isArray(backup?.components) ? backup.components.filter(row => row?.scope === scope) : [];
    const row = rows[0];
    if (rows.length !== 1 || row.result !== "success" || row.candidate_sha !== candidateSha ||
        row.environment !== "production_backup_isolated_restore" ||
        !DIGEST.test(backup?.sha256 || "") || row.backup_sha256 !== backup.sha256 ||
        !DIGEST.test(row.sha256 || "") || !RUN.test(String(row.verification_run_id ?? ""))) {
      blockers.push("restore_component_unverified:" + scope);
    }
  }
  const qa = evidence.qa_configuration;
  if (!qa || qa.result !== "verified" || qa.candidate_sha !== candidateSha ||
      !RUN.test(String(qa.verification_run_id ?? "")) ||
      qa.github_present !== true || qa.edge_present !== true || qa.values_match !== true ||
      qa.distinct_from_worker !== true || qa.role_isolation_test_passed !== true)
    blockers.push("qa_secret_configuration_unverified");
  return {
    candidate_sha: candidateSha, migration_plan: plan, migration_bundle_verified: migrationBundleVerified, blockers,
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
    const candidateSha = evidence.candidate_sha;
    if (!SHA.test(candidateSha || "")) throw new Error("invalid_candidate_sha");
    // Read the exact commit, never a possibly dirty working tree.
    const git = (...args) => execFileSync("git", args, { maxBuffer: 16 * 1024 * 1024 });
    const files = git("ls-tree", "--name-only", candidateSha + ":supabase/migrations")
      .toString().trim().split("\n").filter(file => file.endsWith(".sql"));
    const manifest = JSON.parse(git("show", candidateSha + ":tests/fixtures/fam-staff-migration-rehearsal-manifest.json"));
    const readSql = file => git("show", candidateSha + ":supabase/migrations/" + file);
    const result = assessStaffRelease({ candidateSha, ledger, files, manifest, readSql, evidence });
    console.log(JSON.stringify(result, null, 2));
    if (!result.evidence_complete) process.exitCode = 2;
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  }
}
