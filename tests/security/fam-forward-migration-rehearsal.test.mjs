import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateForwardMigrationSources, validatePinnedLedgerHead, validatePinnedPullRequestBase } from "../../scripts/fam-forward-migration-rehearsal.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const plan = {
  kind: "forward-compatibility-preflight-only",
  candidate_head: "a".repeat(40),
  ledger_head: "b".repeat(40),
  applied_count: 1,
  excluded_historical: ["20261031000000_legacy.sql"],
  pending: [{ filename: "20261126195410_fam_agent_coder_lifecycle_resolution.sql", blob_sha: "d".repeat(40) }],
};
const ledger = {
  applied: [{ version: "20261101000000", name: "initial" }],
  source_missing: [],
  repository_unapplied: ["20261031000000_legacy.sql"],
};
const baselineFiles = [
  { filename: "20261101000000_initial.sql", blob_sha: "c".repeat(40) },
  { filename: plan.excluded_historical[0], blob_sha: "e".repeat(40) },
];
const candidateFiles = [
  ...baselineFiles,
  { filename: plan.pending[0].filename, blob_sha: plan.pending[0].blob_sha },
];
const integratedFiles = [...candidateFiles];

function input(overrides = {}) {
  return {
    plan,
    ledger,
    currentLedger: ledger.applied,
    observedCandidateHead: plan.candidate_head,
    observedLedgerHead: plan.ledger_head,
    baselineFiles,
    candidateFiles,
    integratedFiles,
    ...overrides,
  };
}

test("accepts exact source inventories while keeping result preflight-only", () => {
  const result = validateForwardMigrationSources(input());
  assert.equal(result.status, "preflight_only");
  assert.equal(result.releaseAuthorized, false);
  assert.equal(result.historicalReplay, "not_run");
  assert.equal(result.forwardReplay, "not_run");
});

test("rejects an integrated tree that omits an applied ledger migration source", () => {
  assert.throws(() => validateForwardMigrationSources(input({ integratedFiles: integratedFiles.slice(1) })), /Applied migration source changed during integration/);
});

test("rejects migration changes introduced by synthetic integration", () => {
  assert.throws(() => validateForwardMigrationSources(input({ integratedFiles: integratedFiles.map((file) => file.filename === plan.pending[0].filename ? { ...file, blob_sha: "f".repeat(40) } : file) })), /Pending SQL blob mismatch/);
});

test("rejects a checkout whose HEAD differs from the pinned candidate", () => {
  assert.throws(() => validateForwardMigrationSources(input({ observedCandidateHead: "9".repeat(40) })), /Candidate HEAD mismatch/);
});

test("migration ledger remains pinned independently of a stacked PR base", () => {
  assert.equal(validatePinnedLedgerHead(plan, plan.ledger_head), plan.ledger_head);
  assert.throws(() => validatePinnedLedgerHead(plan, "9".repeat(40)), /PR base revision differs from pinned ledger revision/);
});

test("accepts only the pinned ledger or exact parent PR base in a stacked chain", () => {
  const parentHead = "c".repeat(40);
  assert.equal(validatePinnedPullRequestBase(plan, plan.ledger_head), plan.ledger_head);
  assert.equal(validatePinnedPullRequestBase({ ...plan, stacked_pr_parent_head: parentHead }, parentHead), parentHead);
  assert.equal(validatePinnedPullRequestBase({ ...plan, stacked_pr_parent_heads: [parentHead] }, parentHead), parentHead);
  assert.throws(() => validatePinnedPullRequestBase({ ...plan, stacked_pr_parent_heads: ["invalid"] }, parentHead), /Invalid pinned parent revision/);
  assert.throws(() => validatePinnedPullRequestBase({ ...plan, stacked_pr_parent_head: parentHead }, "9".repeat(40)), /outside the pinned migration chain/);
  assert.throws(() => validatePinnedPullRequestBase({ ...plan, stacked_pr_parent_head: "invalid" }, parentHead), /Invalid pinned parent revision/);
});

test("workflow carries the exact ledger and parent-base pins for this review stack", async () => {
  const [workflow, migrationPlan] = await Promise.all([
    readFile(resolve(root, ".github/workflows/fam-forward-migration-preflight.yml"), "utf8"),
    readFile(resolve(root, "tests/fixtures/fam-forward-migration-plan-2026-12-01.json"), "utf8").then(JSON.parse),
  ]);
  assert.equal(migrationPlan.ledger_head, "c345c161b8d60252895d9bfa0a6d8c8b9189c220");
  assert.equal(migrationPlan.stacked_pr_parent_head, "9c811f3039176422643a29a90249066c80a90a23");
  assert.deepEqual(migrationPlan.stacked_pr_parent_heads, [
    migrationPlan.stacked_pr_parent_head,
    "091c7646e895351a8bc16fac52f5bfe1b8bb78f0",
    "60c5c800a04dda1824f02f28ffca024f890c66e0",
  ]);
  assert.equal(migrationPlan.legal_migration_overlay.source_head, "9d7a5a082bdbfe53f5fcce82a29a206265ba6f30");
  assert.match(workflow, new RegExp(`FAM_EXPECTED_LEDGER_HEAD: ${migrationPlan.ledger_head}`));
  assert.match(workflow, /FAM_OBSERVED_PR_BASE_HEAD: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.equal(validatePinnedPullRequestBase(migrationPlan, migrationPlan.ledger_head), migrationPlan.ledger_head);
  assert.equal(validatePinnedPullRequestBase(migrationPlan, migrationPlan.stacked_pr_parent_head), migrationPlan.stacked_pr_parent_head);
  assert.equal(validatePinnedPullRequestBase(migrationPlan, migrationPlan.stacked_pr_parent_heads[1]), migrationPlan.stacked_pr_parent_heads[1]);
  assert.equal(validatePinnedPullRequestBase(migrationPlan, migrationPlan.stacked_pr_parent_heads[2]), migrationPlan.stacked_pr_parent_heads[2]);
  assert.match(workflow, new RegExp(`ref: ${migrationPlan.legal_migration_overlay.source_head}`));
  for (const migration of migrationPlan.legal_migration_overlay.migrations) {
    assert.ok(workflow.includes(migration.filename));
    assert.ok(workflow.includes(migration.blob_sha));
  }
});

test("schema inventory points to the tracked current-schema bootstrap and its exact digest", async () => {
  const fixtureDir = resolve(root, "tests/fixtures/fam-current-schema-replay");
  const manifest = JSON.parse(await readFile(resolve(fixtureDir, "manifest.json"), "utf8"));
  assert.equal(manifest.historical_baseline, false);
  assert.equal(manifest.full_supabase_replica, false);
  assert.equal(manifest.schema_inventory, "current-schema-bootstrap.sql");
  const inventory = await readFile(resolve(fixtureDir, manifest.schema_inventory));
  const digest = createHash("sha256").update(inventory).digest("hex");
  assert.equal(digest, manifest.schema_inventory_sha256);
  assert.equal(digest, manifest.bootstrap_sha256);
});

 test("current-schema replay uses all pinned migrations in chronological order", async () => {
  const plan=JSON.parse(await readFile(resolve(root,"tests/fixtures/fam-forward-migration-plan-2026-12-01.json"),"utf8"));
  const workflow=await readFile(resolve(root,".github/workflows/fam-forward-migration-preflight.yml"),"utf8");
  const replay=await readFile(resolve(root,"scripts/fam-current-schema-replay.mjs"),"utf8");
  assert.ok(workflow.includes("ref: "+plan.candidate_head));
  const names=[...plan.pending,...plan.legal_migration_overlay.migrations].map(x=>x.filename).sort();
  const actual=[...replay.match(/const migrations = \[([\s\S]*?)\];/)[1].matchAll(/"([^"]+\.sql)"/g)].map(x=>x[1]);
  assert.deepEqual(actual,names);
  assert.ok(replay.includes("fam-staff-queue-capacity-rollback.sql"));
});
