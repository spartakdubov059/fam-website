// Read-only release planning. Never connects to or modifies a database.
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function planMigrationRelease(ledger, files) {
  const rows = Array.isArray(ledger) ? ledger : ledger?.migrations ?? ledger?.applied;
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(files)) throw new Error("invalid_migration_input");
  const applied = new Map(), local = new Map();
  for (const row of rows) {
    if (!row || !/^\d{14}$/.test(row.version) || typeof row.name !== "string" ||
        !/^[a-zA-Z0-9_]+$/.test(row.name) || applied.has(row.version)) throw new Error("invalid_migration_ledger");
    applied.set(row.version, row.name);
  }
  for (const file of files) {
    const match = /^(\d{14})_([a-zA-Z0-9_]+)\.sql$/.exec(file);
    if (!match || local.has(match[1])) throw new Error("invalid_local_migrations");
    local.set(match[1], match[2]);
  }
  const missing = [], mismatched = [], pending = [];
  for (const [version, name] of applied) {
    if (!local.has(version)) missing.push(version);
    else if (local.get(version) !== name) mismatched.push(version);
  }
  const latest = [...applied.keys()].sort().at(-1);
  for (const [version, name] of local) if (!applied.has(version)) pending.push({ version, name });
  pending.sort((a, b) => a.version.localeCompare(b.version));
  const historical = pending.filter(row => row.version <= latest).map(row => row.version);
  return { latest_applied: latest, applied_count: applied.size, missing: missing.sort(),
    mismatched: mismatched.sort(), historical_pending: historical, pending,
    ready_for_review: !missing.length && !mismatched.length && !historical.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error("usage: node scripts/fam-release-migration-plan.mjs <ledger.json>");
    const ledger = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const files = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter(file => file.endsWith(".sql"));
    const plan = planMigrationRelease(ledger, files);
    console.log(JSON.stringify(plan, null, 2));
    if (!plan.ready_for_review) process.exitCode = 2;
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  }
}
