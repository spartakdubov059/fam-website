import test from "node:test";
import assert from "node:assert/strict";
import { assessStaffRelease, STAFF_REQUIRED_CHECKS } from "../../scripts/fam-staff-release-readiness.mjs";

const sha = "a".repeat(40);
const ledger = [{ version: "20261201000000", name: "baseline" }];
const files = ["20261201000000_baseline.sql", "20261202000000_next.sql"];
const evidence = () => ({
  checks: STAFF_REQUIRED_CHECKS.map((name, i) => ({ name, head_sha: sha, status: "completed", conclusion: "success", run_id: String(100 + i) })),
  backup_restore: { scope: "full", sha256: "b".repeat(64), verification_run_id: "123", result: "success", candidate_sha: sha },
  qa_secret_configured: true,
});
const sql = Buffer.from("select 1;");
const manifest = [{ file: files[1], sha256: createHash("sha256").update(sql).digest("hex") }];
const assess = (overrides = {}) => assessStaffRelease({ candidateSha: sha, ledger, files, manifest, readSql: () => sql, evidence: evidence(), ...overrides });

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

test("runtime and scenario evidence cannot be omitted from release readiness", () => {
  for (const name of ["Staff and runtime compatibility", "Staff scenario rehearsal",
    "FAM Qwen attempt fencing SQL", "FAM Qwen coding regression", "Llama runtime guard"]) {
    const e = evidence();
    e.checks = e.checks.filter(row => row.name !== name);
    assert.ok(assess({ evidence: e }).blockers.includes("check_missing_or_unverified:" + name));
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

import { buildStaffMigrationBundle } from "../../scripts/fam-staff-migration-bundle.mjs";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

test("staff bundle holds historical migrations and verifies exact ordered SQL", () => {
  const sql = Buffer.from("select 1;");
  const hash = createHash("sha256").update(sql).digest("hex");
  const input = {
    candidateSha: sha,
    ledger: [{ version: "20261201000000", name: "baseline" }],
    files: ["20261101000000_old.sql", "20261201000000_baseline.sql", "20261202000000_next.sql"],
    manifest: [{ file: "20261202000000_next.sql", sha256: hash }],
    readSql: () => sql,
  };
  const bundle = buildStaffMigrationBundle(input);
  assert.deepEqual(bundle.historical_held, ["20261101000000"]);
  assert.deepEqual(bundle.ordered.map(row => row.file), ["20261202000000_next.sql"]);
  assert.equal(bundle.deployment_authorized, false);
  assert.throws(() => buildStaffMigrationBundle({ ...input, readSql: () => Buffer.from("select 2;") }), /migration_hash_mismatch/);
  assert.throws(() => buildStaffMigrationBundle({ ...input, manifest: [] }), /invalid_bundle_input/);
  assert.throws(() => buildStaffMigrationBundle({ ...input, manifest: [{ file: input.files[0], sha256: hash }] }), /migration_manifest_mismatch/);
  assert.throws(() => buildStaffMigrationBundle({ ...input, files: [...input.files, "20261203000000_extra.sql"] }), /migration_manifest_mismatch/);
  assert.throws(() => buildStaffMigrationBundle({ ...input, ledger: [{ version: "20261201000000", name: "wrong" }] }), /migration_history_mismatch/);
});

test("reviewed staff manifest matches the recorded ledger and repository SQL", () => {
  const ledger = JSON.parse(readFileSync(new URL("../fixtures/supabase-migration-ledger-2026-11-30.json", import.meta.url)));
  const manifest = JSON.parse(readFileSync(new URL("../fixtures/fam-staff-migration-rehearsal-manifest.json", import.meta.url)));
  const directory = new URL("../../supabase/migrations/", import.meta.url);
  const files = readdirSync(directory).filter(file => file.endsWith(".sql"));
  const bundle = buildStaffMigrationBundle({ candidateSha: sha, ledger, files, manifest,
    readSql: file => readFileSync(new URL(file, directory)) });
  assert.equal(bundle.ordered.length, 46);
  assert.equal(bundle.ordered.at(-1).file, "20261218024000_fam_development_advisory_qa_evidence.sql");
  assert.deepEqual(bundle.historical_held, ["20261118212000"]);
});

test("release readiness binds SQL and restore evidence to the candidate", () => {
  const stale = evidence();
  stale.backup_restore.candidate_sha = "c".repeat(40);
  assert.ok(assess({ evidence: stale }).blockers.includes("full_restore_evidence_missing"));
  const changed = assess({ readSql: () => Buffer.from("select 2;") });
  assert.equal(changed.migration_bundle_verified, false);
  assert.ok(changed.blockers.includes("migration_bundle_unverified"));
  assert.equal(changed.evidence_complete, false);
  assert.ok(assess({ manifest: undefined }).blockers.includes("migration_bundle_unverified"));
});
