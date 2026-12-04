import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(new URL("../../supabase/migrations/20261203093000_fam_agent_worker_cron_dispatch.sql", import.meta.url), "utf8");
const replay = await readFile(new URL("../sql/fam-owner-worker-schedule-replay.sql", import.meta.url), "utf8");
const workflow = await readFile(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
const unsafeFixture = await readFile(new URL("../sql/fam-owner-worker-schedule-unsafe-existing.sql", import.meta.url), "utf8");

test("worker cron is bounded, Vault-authenticated, idempotent, and fail-closed", () => {
  assert.match(migration, /fam-agent-worker-every-5-minutes/);
  assert.match(migration, /'\*\/5 \* \* \* \*'/);
  assert.match(migration, /functions\/v1\/fam-agent-worker/);
  assert.match(migration, /vault\.decrypted_secrets/);
  assert.match(migration, /fam_agent_worker_token/);
  assert.match(migration, /x-fam-agent-token/);
  assert.match(migration, /Required Vault secret .* is missing/);
  assert.match(migration, /Duplicate .* jobs require manual review/);
  assert.match(migration, /differs from the safe contract; manual review required/);
  assert.match(migration, /v_job\.active is distinct from true/);
  assert.match(migration, /regexp_replace\(v_job\.command, '\^\[\[:space:\]\]\+\|\[\[:space:\]\]\+\$', '', 'g'\) not in/);
  assert.doesNotMatch(migration, /position\(['"].*(?:worker|vault|token|limit)/i);
  assert.doesNotMatch(migration, /(?:service_role|anon|authenticated).*grant/i);
  assert.doesNotMatch(migration, /(?:sk-[A-Za-z0-9]{12,}|eyJ[A-Za-z0-9_-]{20,})/);
});

test("SQL replay checks one schedule and confirms credentials are looked up at runtime", () => {
  assert.match(replay, /count\(\*\).*jobname/s);
  assert.match(replay, /vault-backed auth/i);
  assert.match(replay, /synthetic-only-test-token/);
  assert.match(replay, /Reapplying the worker migration changed the known-good active schedule/);
  assert.match(unsafeFixture, /command = command \|\| E'\\nselect 1;'/);
  assert.match(workflow, /fam-owner-worker-schedule-unsafe-existing\.sql/);
  assert.match(workflow, /Worker schedule migration accepted an extra SQL statement/);
  assert.match(workflow, /manual review required\.'[\s\\\S]*fam-owner-worker-unsafe-migration\.log/);
});
