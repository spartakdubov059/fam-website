import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbAgentTaskQueue } from '../app/backend/repositories/ydb-agent-task-queue.mjs';
import { createRuPrCheckWorker } from '../app/backend/services/ru-pr-check-worker.mjs';

// Disposable loopback YDB only.
const driver = new Driver('grpc://127.0.0.1:2136/local');
const id = randomUUID();
const sha = 'a'.repeat(40);
try {
  await driver.ready();
  const sql = query(driver);
  await sql`INSERT INTO fam_agent_tasks (id, agent_key, task_type, title, description, priority, status,
      source, approval_required, payload_json, attempt_count, max_attempts, available_at,
      created_at, updated_at, pr_url, pr_commit_sha)
    VALUES (${id}, 'technical', 'coder_patch_request', 'synthetic', 'synthetic', 'normal',
      'awaiting_approval', 'system', false, '{}', Unwrap(CAST(0 AS Uint32)), Unwrap(CAST(1 AS Uint32)),
      CurrentUtcTimestamp(), CurrentUtcTimestamp(), CurrentUtcTimestamp(),
      'https://github.com/spartakdubov059/fam-website/pull/167', ${sha});`;
  const queue = createYdbAgentTaskQueue(sql);
  const run = createRuPrCheckWorker({ queue, verify: async ({ number, sha }) => ({
    ok: true, reason: 'checks_passed', number, sha, codeReview: 'not_verified',
    checks: Array.from({ length: 4 }, () => ({ passed: true })),
  }) });
  assert.equal((await run()).passed, 1);
  assert.equal((await run()).passed, 0);
  const tasks = await sql`SELECT status FROM fam_agent_tasks WHERE id = ${id};`;
  assert.equal(tasks[0][0].status, 'awaiting_approval');
  const events = await sql`SELECT actor FROM fam_agent_task_events WHERE task_id = ${id};`;
  assert.equal(events[0].length, 1);
  assert.equal(events[0][0].actor, 'fam-ru-pr-checker-v1');
  assert.equal(await queue.recordRuPrChecks({ id, number: 167, sha: 'b'.repeat(40) }), false);
  console.log('YDB_RU_PR_CHECK_WORKER_PASS');
} finally { await driver.close(); }
