// Read-only release inventory. This tool cannot authorize or execute migrations.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { planMigrationRelease } from "./fam-release-migration-plan.mjs";

export function buildStaffMigrationBundle({ candidateSha, ledger, files, manifest, readSql }) {
  if (!/^[0-9a-f]{40}$/.test(candidateSha || "") || !Array.isArray(manifest) ||
      !manifest.length || typeof readSql !== "function") throw new Error("invalid_bundle_input");
  const plan = planMigrationRelease(ledger, files);
  if (plan.missing.length || plan.mismatched.length) throw new Error("migration_history_mismatch");
  const held = new Set(plan.historical_pending);
  const expected = plan.pending.filter(row => !held.has(row.version))
    .map(row => row.version + "_" + row.name + ".sql");
  if (expected.length !== manifest.length) throw new Error("migration_manifest_mismatch");
  const ordered = manifest.map((entry, index) => {
    if (!entry || Object.keys(entry).length !== 2 ||
        !/^\d{14}_[a-zA-Z0-9_]+\.sql$/.test(entry.file || "") ||
        entry.file !== expected[index] || !/^[0-9a-f]{64}$/.test(entry.sha256 || "")) {
      throw new Error("migration_manifest_mismatch");
    }
    const digest = createHash("sha256").update(readSql(entry.file)).digest("hex");
    if (digest !== entry.sha256) throw new Error("migration_hash_mismatch");
    return { file: entry.file, sha256: digest };
  });
  return { candidate_sha: candidateSha, latest_applied: plan.latest_applied,
    historical_held: plan.historical_pending, ordered, deployment_authorized: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error("usage: node scripts/fam-staff-migration-bundle.mjs <ledger.json>");
    const git = (...args) => execFileSync("git", args, { maxBuffer: 16 * 1024 * 1024 });
    const sha = git("rev-parse", "HEAD").toString().trim();
    const files = git("ls-tree", "--name-only", "HEAD:supabase/migrations").toString().trim().split("\n")
      .filter(file => file.endsWith(".sql"));
    const manifest = JSON.parse(git("show", "HEAD:tests/fixtures/fam-staff-migration-rehearsal-manifest.json"));
    const ledger = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const bundle = buildStaffMigrationBundle({ candidateSha: sha, ledger, files, manifest,
      readSql: file => git("show", "HEAD:supabase/migrations/" + file) });
    console.log(JSON.stringify(bundle, null, 2));
  } catch (error) {
    console.error(error.message?.startsWith("usage:") ? error.message : "staff_migration_bundle_failed");
    process.exitCode = 1;
  }
}
