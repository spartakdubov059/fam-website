import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const migrationDirectory = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));
const ledgerPath = fileURLToPath(new URL("../fixtures/supabase-migration-ledger-2026-11-30.json", import.meta.url));
const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));

// Supabase identifies migrations by version, not by the full filename.
// Validate the entire directory, including historical and pending files.
function assertUniqueMigrationVersions(filenames) {
  const versions = new Map();
  for (const filename of filenames) {
    const match = /^(\d{14})_[a-z0-9_]+\.sql$/.exec(filename);
    assert.ok(match, `Invalid migration filename: ${filename}`);
    const previous = versions.get(match[1]);
    assert.ok(!previous, `Duplicate migration version ${match[1]}: ${previous} and ${filename}`);
    versions.set(match[1], filename);
  }
}

test("all migration versions are unique across applied, historical and pending sources", () => {
  const entries = readdirSync(migrationDirectory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(".sql"));
  for (const entry of entries) {
    assert.ok(entry.isFile(), `Migration must be a regular SQL file: ${entry.name}`);
  }
  assertUniqueMigrationVersions(entries.map((entry) => entry.name));
  assertUniqueMigrationVersions(ledger.applied.map(({ version, name }) => `${version}_${name}.sql`));
});

test("migration identity guard rejects duplicate versions even with different SQL filenames", () => {
  assert.doesNotThrow(() => assertUniqueMigrationVersions([
    "20261108001537_existing.sql", "20261130000000_pending.sql",
  ]));
  assert.throws(() => assertUniqueMigrationVersions([
    "20261108001537_existing.sql", "20261108001537_historical_extra.sql",
  ]), /Duplicate migration version 20261108001537/);
  assert.throws(() => assertUniqueMigrationVersions([
    "20261130000000_pending.sql", "20261130000000_another_pending.sql",
  ]), /Duplicate migration version 20261130000000/);
  assert.throws(() => assertUniqueMigrationVersions([
    "invalid_pending.sql",
  ]), /Invalid migration filename/);
});


test("tracked migration filenames match the recorded production ledger snapshot", () => {
  const files = new Set(readdirSync(migrationDirectory));
  const expectedNames = ledger.applied.map(({ version, name }) => `${version}_${name}.sql`);
  const missingTrackedSources = expectedNames.filter((name) => !files.has(name));

  assert.deepEqual(
    missingTrackedSources,
    ledger.source_missing,
    "Only the explicitly documented production migrations may lack source files",
  );

  for (const name of ledger.source_missing) {
    assert.ok(!files.has(name), `Do not add reconstructed or guessed SQL for missing source: ${name}`);
  }
});

test("unapplied migrations newer than the live snapshot are allowed as pending PRs", () => {
  const appliedNames = new Set(ledger.applied.map(({ version, name }) => `${version}_${name}.sql`));
  const repositoryOnly = [...readdirSync(migrationDirectory)]
    .filter((name) => name.endsWith(".sql") && !appliedNames.has(name))
    .sort();
  const latestAppliedVersion = ledger.applied.reduce(
    (latest, migration) => migration.version > latest ? migration.version : latest,
    "",
  );
  const historicalUnapplied = [];
  const pending = [];

  for (const filename of repositoryOnly) {
    const match = /^(\d{14})_[a-z0-9_]+\.sql$/.exec(filename);
    assert.ok(match, `Migration filename must have a 14-digit version: ${filename}`);
    if (match[1] > latestAppliedVersion) pending.push(filename);
    else historicalUnapplied.push(filename);
  }

  assert.deepEqual(historicalUnapplied, [...ledger.repository_unapplied].sort());
  const pendingVersions = pending.map((filename) => filename.slice(0, 14));
  assert.equal(new Set(pendingVersions).size, pendingVersions.length, "Pending migrations must have unique versions");
});
