import test from "node:test";
import assert from "node:assert/strict";
import { assessStaffRelease, STAFF_REQUIRED_CHECKS } from "../../scripts/fam-staff-release-readiness.mjs";

const sha = "a".repeat(40);
const ledger = [{ version: "20261201000000", name: "baseline" }];
const files = ["20261201000000_baseline.sql", "20261202000000_next.sql"];
const evidence = () => ({
  reviewed_at: "2026-12-18T12:00:00Z",
  checks: STAFF_REQUIRED_CHECKS.map((name, i) => ({ name, head_sha: sha, status: "completed", conclusion: "success", run_id: String(100 + i) })),
  backup_restore: { scope: "full", sha256: "b".repeat(64), verification_run_id: "123", result: "success",
    project_ref: "tfacqpljrvfpcrhdovbu", candidate_sha: sha, backup_at: "2026-12-18T08:00:00Z", restored_at: "2026-12-18T10:00:00Z" },
  qa_secret_configured: true,
});

test("restore evidence must match the project and candidate and be recent", () => {
  assert.ok(assess({ now: Date.parse("2026-12-20T12:00:00Z") }).blockers.includes("full_restore_evidence_missing"));
  assert.ok(assess({ now: Date.parse("2026-12-17T12:00:00Z") }).blockers.includes("full_restore_evidence_missing"));
  for (const change of [
    b => { b.project_ref = "other"; }, b => { b.candidate_sha = "c".repeat(40); },
    b => { b.backup_at = "2026-12-16T08:00:00Z"; },
    b => { b.restored_at = "2026-12-19T10:00:00Z"; }, b => { delete b.backup_at; },
  ]) {
    const e = evidence(); change(e.backup_restore);
    assert.ok(assess({ evidence: e }).blockers.includes("full_restore_evidence_missing"));
  }
});
const assess = (overrides = {}) => assessStaffRelease({ candidateSha: sha, ledger, files, evidence: evidence(), now: Date.parse("2026-12-18T12:00:00Z"), ...overrides });

test("complete metadata still cannot authorize deployment", () => {
  const result = assess();
  assert.equal(result.evidence_complete, true);
  assert.equal(result.deployment_authorized, false);
  assert.equal(result.migration_plan.pending.length, 1);
});

test("stale, duplicate, failed or missing checks block readiness", () => {
  for (const change of [
    rows => { rows[0].head_sha = "c".repeat(40); },
    rows => { rows.push({ ...rows[0] }); },
    rows => { rows[0].conclusion = "failure"; },
    rows => { rows.shift(); },
    rows => { rows[0].run_id = ""; },
  ]) {
    const e = evidence(); change(e.checks);
    assert.equal(assess({ evidence: e }).evidence_complete, false);
  }
});

test("schema-only backups and historical migrations require separate action", () => {
  const e = evidence();
  e.backup_restore.scope = "schema";
  e.qa_secret_configured = false;
  const result = assess({ evidence: e, files: [...files, "20261101000000_historical.sql"] });
  assert.ok(result.blockers.includes("full_restore_evidence_missing"));
  assert.ok(result.blockers.includes("qa_secret_configuration_unverified"));
  assert.ok(result.blockers.includes("historical_migration_20261101000000"));
  assert.equal(result.deployment_authorized, false);
  e.historical_reviews = [{ version: "20261101000000", disposition: "leave_unapplied", decision_id: "123" }];
  const reviewed = assess({ evidence: e, files: [...files, "20261101000000_historical.sql"] });
  assert.ok(!reviewed.blockers.includes("historical_migration_20261101000000"));
  assert.equal(reviewed.deployment_authorized, false);
  assert.throws(() => assess({ candidateSha: "main" }), /invalid_candidate_sha/);
});
