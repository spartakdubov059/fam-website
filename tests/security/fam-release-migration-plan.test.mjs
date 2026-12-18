import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { planMigrationRelease } from "../../scripts/fam-release-migration-plan.mjs";

test("release planning detects historical gaps and mismatched versions without applying SQL", () => {
  const plan = planMigrationRelease([{ version: "20261101000000", name: "old" },
    { version: "20261103000000", name: "live" }],
    ["20261101000000_wrong.sql", "20261102000000_gap.sql", "20261104000000_next.sql"]);
  assert.deepEqual(plan.missing, ["20261103000000"]);
  assert.deepEqual(plan.mismatched, ["20261101000000"]);
  assert.deepEqual(plan.historical_pending, ["20261102000000"]);
  assert.equal(plan.ready_for_review, false);
});
test("duplicate or malformed migration versions fail closed", () => {
  const row = { version: "20261101000000", name: "old" };
  assert.throws(() => planMigrationRelease([row, row], []));
  assert.throws(() => planMigrationRelease([row], ["20261101000000_old.sql", "20261101000000_other.sql"]));
  assert.throws(() => planMigrationRelease([row], ["bad.sql"]));
});
test("reviewed ledger exposes the known historical grant migration for separate review", () => {
  const ledger = JSON.parse(readFileSync(new URL("../fixtures/supabase-migration-ledger-2026-11-30.json", import.meta.url)));
  const files = readdirSync(new URL("../../supabase/migrations/", import.meta.url)).filter(x => x.endsWith(".sql"));
  const plan = planMigrationRelease(ledger, files);
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.mismatched, []);
  assert.deepEqual(plan.historical_pending, ["20261118212000"]);
  assert.equal(plan.ready_for_review, false);
});
