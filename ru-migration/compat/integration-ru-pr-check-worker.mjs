import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbAgentTaskQueue } from '../app/backend/repositories/ydb-agent-task-queue.mjs';
import { createRuPrCheckWorker } from '../app/backend/services/ru-pr-check-worker.mjs';
import { REQUIRED_RU_WORKFLOWS, createRuPrCheckVerifier } from '../app/backend/services/ru-pr-check-evidence.mjs';

// Disposable loopback YDB only.
const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT || 'grpc://127.0.0.1:2136/local';
if (!/^grpc:\/\/127\.0\.0\.1:\d{4,5}\/local$/.test(endpoint)) throw new Error('loopback_ydb_required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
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
    ok: true, reason: 'checks_passed', number, sha, codeReview: 'not_verified', ownerApproval: 'not_verified',
    checks: REQUIRED_RU_WORKFLOWS.map(({ name }) => ({ name, passed: true })),
  }) });
  assert.equal((await run()).passed, 1);
  assert.equal((await run()).passed, 0);
  const tasks = await sql`SELECT status FROM fam_agent_tasks WHERE id = ${id};`;
  assert.equal(tasks[0][0].status, 'awaiting_approval');
  const events = await sql`SELECT actor FROM fam_agent_task_events WHERE task_id = ${id};`;
  assert.equal(events[0].length, 3);
  assert.deepEqual(events[0].map(e => e.actor).sort(), ['fam-ru-observer-v1', 'fam-ru-pr-checker-v1', 'fam-ru-pr-poll-v1']);
  const [observed] = await sql`SELECT summary FROM fam_agent_task_events WHERE task_id=${id} AND actor='fam-ru-observer-v1';`;
  assert.ok(observed[0].summary.includes(sha) && observed[0].summary.includes('выпуск не подтверждён'));
  // A review can change without a new commit. Refresh after the polling interval.
  await sql`UPDATE fam_agent_task_events SET created_at=Unwrap(CurrentUtcTimestamp()-Interval('PT2H'))
    WHERE task_id=${id} AND actor='fam-ru-pr-poll-v1';`;
  assert.deepEqual((await queue.listRuPrCheckCandidates()).map(item => item.id), [id]);
  const reviewed = createRuPrCheckWorker({ queue, verify: async ({ number, sha }) => ({
    ok: true, reason: 'checks_passed', number, sha, codeReview: 'verified', ownerApproval: 'verified',
    checks: REQUIRED_RU_WORKFLOWS.map(({ name }) => ({ name, passed: true })),
  }) });
  assert.equal((await reviewed()).passed, 1);
  assert.equal((await reviewed()).passed, 0);
  const [history] = await sql`SELECT summary FROM fam_agent_task_events WHERE task_id=${id}
    AND actor='fam-ru-observer-v1' ORDER BY created_at ASC;`;
  assert.equal(history.length, 2);
  assert.ok(history[0].summary.includes('not_verified') && history[1].summary.includes('verified'));
  assert.equal((await sql`SELECT status FROM fam_agent_tasks WHERE id=${id};`)[0][0].status, 'awaiting_approval');
  await sql`UPDATE fam_agent_task_events SET created_at=Unwrap(CurrentUtcTimestamp()-Interval('PT2H'))
    WHERE task_id=${id} AND actor='fam-ru-pr-poll-v1';`;
  const unavailable = createRuPrCheckWorker({ queue, verify: async () => ({ ok: false }) });
  assert.equal((await unavailable()).pending, 1);
  assert.equal((await unavailable()).pending, 0);
  const [unverified] = await sql`SELECT summary FROM fam_agent_task_events WHERE task_id=${id}
    AND actor='fam-ru-observer-v1' ORDER BY created_at DESC LIMIT 1;`;
  assert.ok(unverified[0].summary.includes('актуальные проверки не подтверждены'));
  // A malformed success must also supersede previously verified evidence.
  await sql`UPDATE fam_agent_task_events SET created_at=Unwrap(CurrentUtcTimestamp()-Interval('PT2H'))
    WHERE task_id=${id} AND actor='fam-ru-pr-poll-v1';`;
  assert.equal((await reviewed()).passed, 1);
  await sql`UPDATE fam_agent_task_events SET created_at=Unwrap(CurrentUtcTimestamp()-Interval('PT2H'))
    WHERE task_id=${id} AND actor='fam-ru-pr-poll-v1';`;
  const malformed=createRuPrCheckWorker({queue,verify:async()=>({ok:true,reason:'checks_passed',number:167,sha:'b'.repeat(40)})});
  assert.equal((await malformed()).unavailable,1);
  const [lastObservation]=await sql`SELECT summary FROM fam_agent_task_events WHERE task_id=${id}
    AND actor='fam-ru-observer-v1' ORDER BY created_at DESC LIMIT 1;`;
  assert.ok(lastObservation[0].summary.includes('актуальные проверки не подтверждены'));
  assert.equal(await queue.recordRuPrUnverified({ id, number: 167, sha: 'b'.repeat(40) }), false);
  assert.equal(await queue.recordRuPrChecks({ id, number: 167, sha: 'b'.repeat(40) }), false);
  // Previously checked older tasks must not hide a new task behind the query limit.
  for (let index = 0; index < 21; index++) {
    const oldId = randomUUID();
    await sql`INSERT INTO fam_agent_tasks (id, agent_key, task_type, title, description, priority, status,
        source, approval_required, payload_json, attempt_count, max_attempts, available_at,
        created_at, updated_at, pr_url, pr_commit_sha)
      VALUES (${oldId}, 'technical', 'coder_patch_request', 'synthetic', 'synthetic', 'normal',
        'awaiting_approval', 'system', false, '{}', Unwrap(CAST(0 AS Uint32)), Unwrap(CAST(1 AS Uint32)),
        CurrentUtcTimestamp(), CurrentUtcTimestamp(), Unwrap(CurrentUtcTimestamp() - Interval('P1D')),
        'https://github.com/spartakdubov059/fam-website/pull/167', ${sha});`;
    assert.equal(await queue.recordRuPrChecks({ id: oldId, number: 167, sha }), true);
  }
  const nextId = randomUUID();
  await sql`INSERT INTO fam_agent_tasks (id, agent_key, task_type, title, description, priority, status,
      source, approval_required, payload_json, attempt_count, max_attempts, available_at,
      created_at, updated_at, pr_url, pr_commit_sha)
    VALUES (${nextId}, 'technical', 'coder_patch_request', 'synthetic', 'synthetic', 'normal',
      'awaiting_approval', 'system', false, '{}', Unwrap(CAST(0 AS Uint32)), Unwrap(CAST(1 AS Uint32)),
      CurrentUtcTimestamp(), CurrentUtcTimestamp(), CurrentUtcTimestamp(),
      'https://github.com/spartakdubov059/fam-website/pull/167', ${sha});`;
  assert.deepEqual((await queue.listRuPrCheckCandidates()).map(item => item.id), [nextId]);
  await sql`UPDATE fam_agent_tasks SET pr_commit_sha = ${'b'.repeat(40)} WHERE id = ${id};`;
  const candidates = await queue.listRuPrCheckCandidates();
  assert.ok(candidates.some(item => item.id === id && item.sha === 'b'.repeat(40)));
  // Explicit local opt-in. With the disposable local staging YDB running:
  // FAM_RU_SYNTHETIC_LIVE_PR_SHA=<current-PR-167-head> node ru-migration/compat/integration-ru-pr-check-worker.mjs
  // CI remains fully synthetic and never calls GitHub.
  // Only the disposable YDB above is written. The GitHub verifier is read-only.
  const liveSha = process.env.FAM_RU_SYNTHETIC_LIVE_PR_SHA;
  if (liveSha !== undefined) {
    if (!/^[0-9a-f]{40}$/.test(liveSha)) throw new Error('invalid_live_pr_sha');
    await sql`UPDATE fam_agent_tasks SET status = 'blocked' WHERE id = ${id};`;
    await sql`UPDATE fam_agent_tasks SET status = 'blocked' WHERE id = ${nextId};`;
    const liveId = randomUUID();
    await sql`INSERT INTO fam_agent_tasks (id, agent_key, task_type, title, description, priority, status,
        source, approval_required, payload_json, attempt_count, max_attempts, available_at,
        created_at, updated_at, pr_url, pr_commit_sha)
      VALUES (${liveId}, 'technical', 'coder_patch_request', 'synthetic', 'synthetic', 'normal',
        'awaiting_approval', 'system', false, '{}', Unwrap(CAST(0 AS Uint32)), Unwrap(CAST(1 AS Uint32)),
        CurrentUtcTimestamp(), CurrentUtcTimestamp(), CurrentUtcTimestamp(),
        'https://github.com/spartakdubov059/fam-website/pull/167', ${liveSha});`;
    const liveWorker = createRuPrCheckWorker({ queue, verify: createRuPrCheckVerifier() });
    const result = await liveWorker();
    assert.equal(result.passed, 1, JSON.stringify(result));
    assert.equal(result.approval_changed, false);
    assert.equal((await liveWorker()).passed, 0);
    assert.equal((await sql`SELECT status FROM fam_agent_tasks WHERE id = ${liveId};`)[0][0].status, 'awaiting_approval');
    assert.equal((await sql`SELECT actor FROM fam_agent_task_events WHERE task_id = ${liveId} AND actor='fam-ru-pr-checker-v1';`)[0][0].actor, 'fam-ru-pr-checker-v1');
    console.log('YDB_LIVE_READ_ONLY_PR_CHECK_PASS');
  }
  console.log('YDB_RU_PR_CHECK_WORKER_PASS');
} finally { await driver.close(); }
