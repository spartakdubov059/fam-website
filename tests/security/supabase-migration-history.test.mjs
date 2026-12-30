import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

const directory = new URL("../../supabase/migrations/", import.meta.url);
const readJson = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const ledger = readJson("../fixtures/supabase-migration-ledger-2026-11-30.json");
const blobs = readJson("../fixtures/fam-reconciled-migration-blobs.json");

test("all recorded production migration versions have exactly matching local filenames", () => {
  const files = new Set(readdirSync(directory));
  const versions = new Set();
  for (const { version, name } of ledger.applied) {
    assert.match(version, /^\d{14}$/);
    assert.ok(!versions.has(version), `Duplicate ledger version ${version}`);
    versions.add(version);
    const expected = `${version}_${name}.sql`;
    assert.ok(files.has(expected), `Missing applied migration: ${expected}`);
  }
  const latest = [...versions].sort().at(-1);
  const pendingHistorical = [...files].filter(file => /^\d{14}_.+\.sql$/.test(file) &&
    file.slice(0, 14) <= latest && !versions.has(file.slice(0, 14))).sort();
  assert.deepEqual(pendingHistorical, [...ledger.repository_unapplied].sort(),
    "Historical files missing from the ledger require an explicit review");
});

test("reconciled SQL remains byte-for-byte identical to the reviewed migration sources", () => {
  for (const [file, expected] of Object.entries(blobs)) {
    const bytes = readFileSync(new URL(file, directory));
    const actual = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    assert.equal(actual, expected, `Historical SQL changed: ${file}`);
  }
});
