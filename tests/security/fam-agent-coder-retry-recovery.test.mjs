import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL("../../supabase/migrations/20261111182622_recover_expired_fam_coder_tasks_after_final_attempt.sql", import.meta.url),
  "utf8",
);

test("Qwen claim function closes expired leases after the final permitted attempt", () => {
  assert.match(migration, /create or replace function public\.claim_fam_agent_coder_tasks/i);
  assert.match(migration, /security invoker/i);
  assert.match(migration, /set search_path = ''/i);
  assert.match(migration, /with exhausted as \(/i);
  assert.match(migration, /t\.status in \('claimed', 'in_progress'\)/i);
  assert.match(migration, /t\.lease_expires_at <= pg_catalog\.now\(\)/i);
  assert.match(migration, /t\.attempt_count >= t\.max_attempts/i);
  assert.match(migration, /set status = 'failed'/i);
  assert.match(migration, /claimed_by = null/i);
  assert.match(migration, /lease_expires_at = null/i);
  assert.match(migration, /insert into private\.fam_agent_task_events/i);
});

test("Qwen retry recovery preserves worker-only RPC access and atomic allowlisted claims", () => {
  assert.match(migration, /revoke all on function public\.claim_fam_agent_coder_tasks[^;]+from public,anon,authenticated/i);
  assert.match(migration, /grant execute on function public\.claim_fam_agent_coder_tasks[^;]+to service_role/i);
  assert.match(migration, /for update skip locked/i);
  assert.match(migration, /t\.approval_required = false/i);
  assert.match(migration, /t\.source in \('system', 'scheduled_audit'\)/i);
  assert.match(migration, /audit_frontend_runtime/i);
  assert.match(migration, /audit_client_resilience/i);
  assert.match(migration, /audit_accessibility/i);
  assert.doesNotMatch(migration, /drop table|delete from private\.fam_agent_tasks/i);
});


test("Qwen lease recovery only closes expired tasks owned by the Qwen worker and allowed source", () => {
  const scopedMigration = readFileSync(
    new URL("../../supabase/migrations/20261111184531_scope_qwen_retry_reaper_to_claimed_system_tasks.sql", import.meta.url),
    "utf8",
  );
  assert.match(scopedMigration, /t\.source in \('system', 'scheduled_audit'\)/i);
  assert.match(scopedMigration, /t\.claimed_by = p_worker_id/i);
  assert.match(scopedMigration, /t\.status in \('claimed', 'in_progress'\)/i);

  const recoveryMigration = readFileSync(
    new URL("../../supabase/migrations/20261111182622_recover_expired_fam_coder_tasks_after_final_attempt.sql", import.meta.url),
    "utf8",
  );
  assert.match(recoveryMigration, /t\.attempt_count >= t\.max_attempts/i);
});

test("new Qwen recovery migration requeues only expired retryable Qwen tasks and clears stale lifecycle", () => {
  const migration = readFileSync(
    new URL("../../supabase/migrations/20261123031859_fam_qwen_retry_recovery.sql", import.meta.url),
    "utf8",
  );
  assert.match(migration, /t\.claimed_by = p_worker_id/i);
  assert.match(migration, /t\.attempt_count < t\.max_attempts/i);
  assert.match(migration, /set status = 'queued'/i);
  assert.match(migration, /result_summary = 'Ограниченное техническое задание принято локальным анализатором\.'/i);
  assert.match(migration, /for update skip locked/i);
  assert.doesNotMatch(migration, /delete from private\.fam_agent_tasks/i);
});

test("run-scoped Qwen leases can be recovered by a different workflow run", () => {
  const migration = readFileSync(
    new URL("../../supabase/migrations/20261215120000_fam_qwen_cross_run_lease_recovery.sql", import.meta.url),
    "utf8",
  );
  assert.match(migration, /v_occurrences = 2/);
  assert.match(migration, /t\.claimed_by ~ '\^fam-agent-qwen-coder-v1-\[0-9\]\{1,20\}-\[1-9\]\[0-9\]\{0,8\}\$'/);
  assert.match(migration, /Unexpected Qwen retry reaper definition/);
  assert.doesNotMatch(migration, /set status\s*=\s*'queued'/i);

  const replay = readFileSync(
    new URL("../sql/fam-owner-triage-replay.sql", import.meta.url),
    "utf8",
  );
  assert.match(replay, /claim_fam_agent_coder_tasks\('fam-agent-qwen-coder-v1-1001-1',1,7200\)/);
  assert.match(replay, /claim_fam_agent_coder_tasks\('fam-agent-qwen-coder-v1-1002-1',1,7200\)/);
  assert.match(replay, /claim_fam_agent_coder_tasks\('fam-agent-qwen-coder-v1-1003-1',1,7200\)/);
  assert.match(replay, /prior_run_heartbeat_rejected/);
  assert.match(replay, /prior_run_advance_rejected/);
  assert.match(replay, /prior_run_finish_rejected/);
  assert.match(replay, /recovered_task_still_owned_by_current_run/);
});
