import test from 'node:test';
import assert from 'node:assert/strict';
import { createYdbAgentTaskQueue } from '../repositories/ydb-agent-task-queue.mjs';

function fakeSql(respond) {
  const calls = [];
  const sql = (strings, ...values) => {
    const query = strings.join('?'); calls.push({ query, values });
    return Promise.resolve(respond(query, values));
  };
  sql.begin = (options, callback) => (callback || options)(sql);
  return { sql, calls };
}

test('safe task enqueue is idempotent and accepts only fixed task types and their scheduled UTC slots', async () => {
  let exists = false;
  const { sql, calls } = fakeSql((query) => {
    if (query.includes('SELECT status FROM fam_agent_tasks')) return exists ? [[{ status: 'queued' }]] : [[]];
    if (query.includes('INSERT INTO fam_agent_tasks')) exists = true;
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  const first = await queue.enqueueSafeTask('queue_health_check', '2026-11-20T03:00');
  const second = await queue.enqueueSafeTask('queue_health_check', '2026-11-20T03:00');
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(first.id, second.id);
  assert.equal(calls.filter(call => call.query.includes('INSERT INTO fam_agent_tasks')).length, 1);
  await assert.rejects(queue.enqueueSafeTask('coder_patch_request', '2026-11-20T03:00'), /safe agent task/);
  await assert.rejects(queue.enqueueSafeTask('queue_health_check', '2026-11-20T03:07'), /safe agent task/);
});

test('safe scheduled tasks accept their source UTC schedule slots, including 03:40 system health', async () => {
  const { sql, calls } = fakeSql(() => [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  for (const [taskType, slot] of [
    ['system_health_check', '2026-11-20T03:40'],
    ['daily_report_digest', '2026-11-20T04:00'],
    ['site_error_digest', '2026-11-20T04:30'],
  ]) {
    assert.equal((await queue.enqueueSafeTask(taskType, slot)).created, true);
  }
  assert.equal(calls.filter(call => call.query.includes('INSERT INTO fam_agent_tasks')).length, 3);
  await assert.rejects(queue.enqueueSafeTask('system_health_check', '2026-11-20T03:45'), /safe agent task/);
  await assert.rejects(queue.enqueueSafeTask('daily_report_digest', '2026-11-20T04:15'), /safe agent task/);
  for (const minute of ['00', '15', '45']) {
    await assert.rejects(queue.enqueueSafeTask('site_error_digest', `2026-11-20T04:${minute}`), /safe agent task/);
  }
  await assert.rejects(queue.enqueueSafeTask('site_error_digest', '2026-11-20T04:17'), /safe agent task/);
});

test('coder producer creates only one bounded task from allowlisted aggregate events', async () => {
  let inserted = false;
  const { sql, calls } = fakeSql(query => {
    if (query.includes('SELECT status FROM fam_agent_tasks')) return inserted ? [[{ status: 'blocked' }]] : [[]];
    if (query.includes("task_type = 'coder_patch_request'")) return inserted ? [[{ id: '33333333-3333-4333-8333-333333333333' }]] : [[]];
    if (query.includes('SUM(event_count)')) return [[{ event_code: 'js_runtime', page_area: 'other', occurrences: 4 }]];
    if (query.includes('INSERT INTO fam_agent_tasks') && query.includes('VALUES')) inserted = true;
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  const first = await queue.enqueueSafeCoderTask('2026-11-20T03:15');
  const second = await queue.enqueueSafeCoderTask('2026-11-20T03:15');
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(first.task_key, 'audit_frontend_runtime');
  const insert = calls.find(call => call.query.includes('INSERT INTO fam_agent_tasks') && call.query.includes('VALUES'));
  assert.ok(insert);
  assert.match(insert.query, /payload_json/);
  assert.ok(insert.values.includes(JSON.stringify({ task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 4 })));
  await assert.rejects(queue.enqueueSafeCoderTask('2026-11-20T03:11'), /coder slot/);
});

test('coder producer maps every upstream technical event to a fixed aggregate audit task', async () => {
  const cases = [
    ['js_runtime', 'audit_frontend_runtime'],
    ['unhandled_rejection', 'audit_frontend_runtime'],
    ['listings_load_failed', 'audit_client_resilience'],
    ['notifications_load_failed', 'audit_client_resilience'],
    ['database_request_failed', 'audit_client_resilience'],
    ['auth_backend_failed', 'audit_client_resilience'],
  ];
  for (const [eventCode, expectedTaskKey] of cases) {
    const { sql, calls } = fakeSql(query => query.includes('SUM(event_count)')
      ? [[{ event_code: eventCode, page_area: 'other', occurrences: 3 }]] : [[]]);
    const queue = createYdbAgentTaskQueue(sql);
    const result = await queue.enqueueSafeCoderTask('2026-11-20T03:15');
    const insert = calls.find(call => call.query.includes('INSERT INTO fam_agent_tasks'));
    const payload = JSON.parse(insert.values.find(value => typeof value === 'string' && value.includes('"task_key"')));
    assert.equal(result.created, true, eventCode);
    assert.equal(payload.task_key, expectedTaskKey, eventCode);
    assert.equal(payload.event_code, eventCode, eventCode);
    assert.match(calls.find(call => call.query.includes('SUM(event_count)')).query, /notifications_load_failed.*database_request_failed.*auth_backend_failed/s);
  }
});

test('coder producer refuses unknown aggregate event codes even if returned by the database', async () => {
  const { sql, calls } = fakeSql(query => query.includes('SUM(event_count)')
    ? [[{ event_code: 'unlisted_event', page_area: 'other', occurrences: 3 }]] : [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  assert.deepEqual(await queue.enqueueSafeCoderTask('2026-11-20T03:15'),
    { created: false, reason: 'no_threshold_event' });
  assert.equal(calls.some(call => call.query.includes('INSERT INTO fam_agent_tasks')), false);
});

test('coder task release restores an unstarted claim without consuming a retry attempt', async () => {
  const taskId = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const { sql, calls } = fakeSql(query => query.includes('SELECT status, claimed_by, claim_token, attempt_count')
    ? [[{ status: 'claimed', claimed_by: 'fam-agent-qwen-coder-v1', claim_token: claimToken,
      attempt_count: 1, lease_valid: true }]] : [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  assert.equal(await queue.releaseSafeCoderTask({ id: taskId, workerId: 'fam-agent-qwen-coder-v1', claimToken }), true);
  const update = calls.find(call => call.query.includes('UPDATE fam_agent_tasks SET status ='));
  assert.ok(update);
  assert.match(update.query, /attempt_count > 0/);
  assert.match(update.query, /status = 'claimed'/);
  assert.ok(calls.some(call => call.query.includes("'retry_scheduled'")));
  assert.equal(await queue.releaseSafeCoderTask({ id: taskId, workerId: 'fam-agent-qwen-coder-v1', claimToken }), true);
  await assert.rejects(queue.releaseSafeCoderTask({ id: taskId, workerId: 'other-worker', claimToken }), /coder task release/);
});

test('coder queue health returns only bounded aggregate status fields', async () => {
  const { sql, calls } = fakeSql(query => {
    if (query.includes('GROUP BY status')) return [[
      { status: 'queued', count: '4' }, { status: 'claimed', count: 1 }, { status: 'in_progress', count: 2 },
      { status: 'awaiting_approval', count: 1 }, { status: 'failed', count: 7 }, { status: 'completed', count: 10 },
    ]];
    if (query.includes("status = 'failed'")) return [[{ count: '3' }]];
    if (query.includes("lease_expires_at <= CurrentUtcTimestamp()")) return [[{ count: 1 }]];
    if (query.includes('MIN(created_at)')) return [[{ oldest_queued_at: new Date(Date.now() - 17 * 60_000) }]];
    return [[]];
  });
  const health = await createYdbAgentTaskQueue(sql).getAgentTaskQueueHealth();
  assert.deepEqual(Object.keys(health).sort(), [
    'awaiting_approval', 'claimed', 'expired_leases', 'failed_last_24h', 'in_progress', 'oldest_queued_minutes', 'queued',
  ]);
  assert.equal(health.queued, 4);
  assert.equal(health.claimed, 1);
  assert.equal(health.in_progress, 2);
  assert.equal(health.awaiting_approval, 1);
  assert.equal(health.failed_last_24h, 3);
  assert.equal(health.expired_leases, 1);
  assert.ok(health.oldest_queued_minutes >= 17 && health.oldest_queued_minutes <= 18);
  assert.ok(calls.every(({ query }) => !/payload_json|result_summary|school_id|user_id/.test(query)));
});

test('coder queue health rejects invalid statuses and unbounded counts', async () => {
  const invalidStatus = fakeSql(query => query.includes('GROUP BY status') ? [[{ status: 'unknown', count: 1 }]] : [[]]).sql;
  await assert.rejects(createYdbAgentTaskQueue(invalidStatus).getAgentTaskQueueHealth(), /invalid agent task status/);
  const excessiveCount = fakeSql(query => query.includes('GROUP BY status') ? [[{ status: 'queued', count: 10_000_001 }]] : [[]]).sql;
  await assert.rejects(createYdbAgentTaskQueue(excessiveCount).getAgentTaskQueueHealth(), /invalid agent task count/);
});

test('coder producer caps 24-hour event aggregates to the bridge payload limit', async () => {
  const { sql, calls } = fakeSql(query => query.includes('SUM(event_count)')
    ? [[{ event_code: 'js_runtime', page_area: 'other', occurrences: 24_000 }]] : [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  const result = await queue.enqueueSafeCoderTask('2026-11-20T03:30');
  const insert = calls.find(call => call.query.includes('INSERT INTO fam_agent_tasks'));
  const payload = JSON.parse(insert.values.find(value => typeof value === 'string' && value.includes('"task_key"')));
  assert.equal(result.created, true);
  assert.equal(payload.occurrences, 1000, 'payload remains within the coder bridge validation bound');
});

test('coder bridge claims only allowlisted aggregate payload and finishes the matching live lease', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const calls = [];
  let finished = false; let savedToken;
  const { sql } = fakeSql((query, values) => {
    calls.push(query);
    if (query.includes('SELECT id, payload_json')) return [[{ id,
      payload_json: JSON.stringify({ task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 7 }),
      status: 'queued', attempt_count: 0, max_attempts: 2, available: true, lease_expired: false }]];
    if (query.includes('SET status = Unwrap(CAST(') && query.includes('claim_token = ?')) savedToken = values[1];
    if (query.includes('RETURNING id')) return [[{ id }]];
    if (query.includes('SELECT status, claimed_by, claim_token')) return [[{ status: 'claimed',
      claimed_by: 'fam-agent-qwen-coder-v1', claim_token: savedToken, lease_valid: true }]];
    if (query.includes('finished_at = CASE')) finished = true;
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  const task = await queue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.deepEqual({ id: task.id, task_key: task.task_key, event_code: task.event_code,
    page_area: task.page_area, occurrences: task.occurrences },
  { id, task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 7 });
  assert.ok(calls.some(query => query.includes("task_type = 'coder_patch_request'")));
  const claimQuery = calls.find(query => query.includes('SELECT id, payload_json'));
  assert.match(claimQuery, /ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,\s*created_at ASC/,
    'coder claims preserve the source priority ordering');
  assert.match(task.claim_token, /^[0-9a-f-]{36}$/i);
  assert.equal(await queue.finishSafeCoderTask({ id, workerId: 'fam-agent-qwen-coder-v1',
    claimToken: task.claim_token, resultCode: 'model_no_patch' }), true);
  assert.equal(finished, true);
  assert.ok(calls.some(query => query.includes('source IN (\'system\', \'scheduled_audit\')')
    && query.includes('approval_required = false')), 'coder completion stays within the approved internal queue scope');
  await assert.rejects(queue.claimSafeCoderTask({ workerId: 'wrong-worker', leaseSeconds: 7200 }), /coder worker claim/);
  await assert.rejects(queue.finishSafeCoderTask({ id, workerId: 'wrong-worker', claimToken, resultCode: 'model_no_patch' }), /coder task result/);
});

test('coder task lifecycle enforces claim capability, bounded leases and ordered terminal transitions', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const workerId = 'fam-agent-qwen-coder-v1';
  const state = { status: 'claimed', claimed_by: workerId, claim_token: claimToken, lease_valid: true,
    result_summary: null, pr_url: null, pr_commit_sha: null };
  const calls = [];
  const { sql } = fakeSql((query, values) => {
    calls.push({ query, values });
    if (query.includes('SELECT status, result_summary, claimed_by, claim_token')) return [[{ ...state }]];
    if (query.includes('SELECT status, claimed_by, claim_token')) return [[{ ...state }]];
    if (query.includes("SET status = 'in_progress'")) {
      state.status = 'in_progress'; state.result_summary = values[0];
    } else if (query.includes('SET status = ?')) {
      state.status = values[0]; state.result_summary = values[1];
      if (query.includes('pr_url = ?')) { state.pr_url = values[2]; state.pr_commit_sha = values[3]; }
      if (query.includes('claim_token = CAST(NULL AS Utf8?)')) { state.claimed_by = null; state.claim_token = null; }
    }
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  assert.equal(await queue.startSafeCoderTask({ id, workerId, claimToken }), true);
  assert.equal(state.status, 'in_progress');
  assert.equal(state.result_summary, 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.');
  assert.ok(calls[1].query.includes("Interval('PT30M')"));
  assert.equal(await queue.heartbeatSafeCoderTask({ id, workerId, claimToken }), true);
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'model_generated', patchSha256: 'a'.repeat(64) }), true);
  assert.equal(await queue.heartbeatSafeCoderTask({ id, workerId, claimToken }), true);
  await assert.rejects(queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'qa_passed' }), /coder task stage/);
  await assert.rejects(queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'qa_passed', reviewerId: workerId }), /coder task stage/);
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'qa_passed', reviewerId: 'fam-ru-independent-qa-v1', patchSha256: 'b'.repeat(64) }), false);
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'qa_passed', reviewerId: 'fam-ru-independent-qa-v1', patchSha256: 'a'.repeat(64) }), true);
  assert.match(state.result_summary, /Независимая проверка сообщила/);
  assert.match(state.result_summary, /sha256:a{64}/);
  assert.doesNotMatch(state.result_summary, /Независимая QA прошла/);
  const prUrl = 'https://github.com/spartakdubov059/fam-website/pull/42';
  const commitSha = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'pr_created',
    prNumber: 42, prUrl, commitSha }), true);
  assert.equal(state.pr_url, prUrl);
  assert.equal(state.pr_commit_sha, commitSha);
  assert.ok(state.result_summary.includes(`${prUrl} (${commitSha})`));
  assert.ok(state.result_summary.includes('[sha256:' + 'a'.repeat(64) + ']'));
  assert.match(state.result_summary, /независимая проверка кода, CI и решение владельца ещё ожидаются/);
  assert.equal(state.status, 'awaiting_approval', 'a created PR is visible without an active worker lease');
  assert.equal(state.claimed_by, null, 'PR transition releases the worker lease');
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'qa_passed', reviewerId: 'fam-ru-independent-qa-v1', patchSha256: 'a'.repeat(64) }), false);
  assert.ok(calls.filter(call => call.query.includes('coder_patch_request')).every(call =>
    call.query.includes('source IN (\'system\', \'scheduled_audit\')') && call.query.includes('approval_required = false')),
  'all lifecycle reads and writes stay within the approved internal queue scope');
  await assert.rejects(queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'pr_created' }), /coder task stage/);
  await assert.rejects(queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'pr_created',
    prNumber: 42, prUrl: 'https://github.com/attacker/repo/pull/42', commitSha }), /coder task stage/);
  await assert.rejects(queue.startSafeCoderTask({ id, workerId: 'wrong-worker', claimToken }), /coder task start/);
});

test('coder QA failure can close a task before qa_passed is recorded', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const workerId = 'fam-agent-qwen-coder-v1';
  const state = { status: 'claimed', claimed_by: workerId, claim_token: claimToken, lease_valid: true, result_summary: null };
  const { sql, calls } = fakeSql((query, values) => {
    if (query.includes('SELECT status, result_summary, claimed_by, claim_token')) return [[{ ...state }]];
    if (query.includes('SELECT status, claimed_by, claim_token')) return [[{ ...state }]];
    if (query.includes("SET status = 'in_progress'")) {
      state.status = 'in_progress'; state.result_summary = values[0];
    } else if (query.includes('SET status = ?')) {
      state.status = values[0]; state.result_summary = values[1];
      if (query.includes('claim_token = CAST(NULL AS Utf8?)')) { state.claimed_by = null; state.claim_token = null; }
    }
    calls.push({ query, values });
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  assert.equal(await queue.startSafeCoderTask({ id, workerId, claimToken }), true);
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'model_generated', patchSha256: 'a'.repeat(64) }), true);
  assert.equal(await queue.advanceSafeCoderTask({ id, workerId, claimToken, stage: 'qa_failed', reviewerId: 'fam-ru-independent-qa-v1', patchSha256: 'a'.repeat(64) }), true);
  assert.equal(state.status, 'blocked');
  assert.match(state.result_summary, /Независимая проверка не подтвердила/);
  assert.match(state.result_summary, /до разбора/);
  assert.equal(state.claim_token, null, 'failed QA releases the worker lease');
  const qaUpdate = calls.find(call => call.query.includes('SET status = ?') && call.values[0] === 'blocked');
  assert.ok(qaUpdate.values.includes('Модель подготовила предложение; независимая QA ещё не подтверждена. [sha256:' + 'a'.repeat(64) + ']'),
    'the state transition is compare-and-set against the exact stage that was recorded');
});

test('coder claim closes expired final leases and requeues expired retryable leases before claim', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const calls = [];
  const { sql } = fakeSql((query, values) => {
    calls.push({ query, values });
    if (query.includes('SELECT id, claim_token FROM fam_agent_tasks')) return [[{ id, claim_token: claimToken }]];
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  assert.equal(await queue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 }), null);
  const recovery = calls.find(call => call.query.includes('SELECT id, claim_token FROM fam_agent_tasks'));
  assert.ok(recovery);
  assert.match(recovery.query, /source IN \('system', 'scheduled_audit'\)/);
  assert.match(recovery.query, /claimed_by = \?/);
  assert.match(recovery.query, /attempt_count >= max_attempts/);
  const update = calls.find(call => call.query.includes("SET status = Unwrap(CAST('failed'"));
  assert.ok(update);
  assert.ok(update.query.includes('claim_token = ?'));
  assert.deepEqual(update.values.slice(0, 2), [
    'Локальный анализатор исчерпал число попыток после истечения аренды.', id,
  ]);
  assert.ok(calls.some(call => call.query.includes('INSERT INTO fam_agent_task_events')
    && call.query.includes('Задача закрыта после истечения аренды последней разрешённой попытки.')));
  const retryId = '33333333-3333-4333-8333-333333333333';
  const retryToken = '44444444-4444-4444-8444-444444444444';
  const retryCalls = [];
  const retrySql = fakeSql((query, values) => {
    retryCalls.push({ query, values });
    if (query.includes('SELECT id, claim_token FROM fam_agent_tasks')) return [[{ id: retryId, claim_token: retryToken }]];
    if (query.includes("SELECT id, payload_json, status, attempt_count")) return [[{
      id: retryId, payload_json: JSON.stringify({ task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 3 }),
      status: 'queued', attempt_count: 1, max_attempts: 3, available: true, lease_expired: true,
    }]];
    if (query.includes('RETURNING id')) return [[{ id: retryId }]];
    return [[]];
  }).sql;
  const retryQueue = createYdbAgentTaskQueue(retrySql);
  const retried = await retryQueue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.equal(retried.id, retryId);
  const retryRecovery = retryCalls.find(call => call.query.includes("SET status = Unwrap(CAST('queued'"));
  assert.ok(retryRecovery);
  for (const field of ['claim_token', 'claimed_at', 'lease_expires_at', 'started_at', 'finished_at']) {
    assert.ok(retryRecovery.query.includes(`${field} = CAST(NULL`), `recovery clears ${field}`);
  }
  assert.ok(retryCalls.some(call => call.query.includes("'retry_scheduled'")));
  assert.match(retryCalls.find(call => call.query.includes('SELECT id, payload_json, status, attempt_count')).query,
    /status = 'queued'/);
});

test('coder claim retries only bounded model failures when no other coder task is active', async () => {
  const id = '55555555-5555-4555-8555-555555555555';
  const payload = { task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 3 };
  const calls = [];
  const { sql } = fakeSql((query, values) => {
    calls.push({ query, values });
    if (query.includes("status = 'failed'") && query.includes('Локальный анализатор завершился с ошибкой.')) {
      return [[{ id }]];
    }
    if (query.includes('SELECT id, claim_token FROM fam_agent_tasks')) return [[]];
    if (query.includes('SELECT id, payload_json, status, attempt_count')) return [[{
      id, payload_json: JSON.stringify(payload), status: 'queued', attempt_count: 1,
      max_attempts: 2, available: true, lease_expired: true,
    }]];
    if (query.includes('RETURNING id')) return [[{ id }]];
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  const claim = await queue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 });
  assert.equal(claim.id, id);
  assert.deepEqual({ task_key: claim.task_key, event_code: claim.event_code, page_area: claim.page_area, occurrences: claim.occurrences }, payload);

  const eligibility = calls.find(call => call.query.includes('status = \'failed\''));
  assert.ok(eligibility);
  assert.match(eligibility.query, /attempt_count < max_attempts/);
  const activeGuard = calls.find(call => call.query.includes('SELECT id FROM fam_agent_tasks')
    && call.query.includes("status IN ('queued', 'claimed', 'in_progress')"));
  assert.match(activeGuard.query, /status IN \('queued', 'claimed', 'in_progress'\)/);
  assert.match(eligibility.query, /result_summary = 'Локальный анализатор завершился с ошибкой\.'/);
  const reset = calls.find(call => call.query.includes("SET status = Unwrap(CAST('queued'"));
  assert.ok(reset);
  for (const field of ['claimed_by', 'claim_token', 'claimed_at', 'lease_expires_at', 'started_at', 'finished_at']) {
    assert.ok(reset.query.includes(`${field} = CAST(NULL`), `retry clears ${field}`);
  }
  assert.ok(reset.query.includes('available_at = CurrentUtcTimestamp()'));
  assert.ok(calls.some(call => call.query.includes("'retry_scheduled'")
    && call.query.includes('Временный сбой запуска будет повторён в пределах разрешённого лимита.')));
});

test('coder claim closes queued work older than seven days without invoking the worker', async () => {
  const id = '66666666-6666-4666-8666-666666666666';
  const calls = [];
  const { sql } = fakeSql((query, values) => {
    calls.push({ query, values });
    if (query.includes('SELECT id FROM fam_agent_tasks') && query.includes("status = 'queued'")
        && query.includes("Interval('P7D')")) return [[{ id }]];
    if (query.includes('RETURNING id')) return [[{ id }]];
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  assert.equal(await queue.claimSafeCoderTask({ workerId: 'fam-agent-qwen-coder-v1', leaseSeconds: 7200 }), null);
  const staleSelect = calls.find(call => call.query.includes('SELECT id FROM fam_agent_tasks')
    && call.query.includes("status = 'queued'") && call.query.includes("Interval('P7D')"));
  assert.ok(staleSelect);
  assert.match(staleSelect.query, /source IN \('system', 'scheduled_audit'\)/);
  const close = calls.find(call => call.query.includes("SET status = Unwrap(CAST('failed'")
    && call.query.includes("Interval('P7D')"));
  assert.ok(close);
  for (const field of ['claimed_by', 'claim_token', 'claimed_at', 'lease_expires_at']) {
    assert.ok(close.query.includes(field + ' = CAST(NULL'), 'stale close clears ' + field);
  }
  assert.ok(calls.some(call => call.query.includes('возраст очереди превысил семь дней.')));
  const retry = calls.find(call => call.query.includes("result_summary = 'Локальный анализатор завершился с ошибкой.'"));
  assert.ok(retry?.query.includes("created_at >= CurrentUtcTimestamp() - Interval('P7D')"));
  const claim = calls.find(call => call.query.includes('SELECT id, payload_json'));
  assert.ok(claim?.query.includes("created_at >= CurrentUtcTimestamp() - Interval('P7D')"));
});

test('agent task metrics expose only bounded aggregates for known agents and states', async () => {
  const { sql, calls } = fakeSql(query => query.includes('SELECT agent_key, status, COUNT(*) AS count')
    ? [[{ agent_key: 'technical', status: 'completed', count: 7 }]] : [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  assert.deepEqual(await queue.getAgentTaskMetrics(), [{ agent_key: 'technical', status: 'completed', count: 7 }]);
  assert.match(calls[0].query, /GROUP BY agent_key, status/);
  assert.match(calls[0].query, /LIMIT 56/);
  assert.doesNotMatch(calls[0].query, /SELECT[^;]*(?:\bid\b|payload_json|result_summary|school_id|user_id)/i);
  for (const invalid of [
    { agent_key: 'unknown', status: 'completed', count: 1 },
    { agent_key: 'technical', status: 'unknown', count: 1 },
    { agent_key: 'technical', status: 'completed', count: 10_000_001 },
  ]) {
    const invalidQueue = createYdbAgentTaskQueue(fakeSql(() => [[invalid]]).sql);
    await assert.rejects(invalidQueue.getAgentTaskMetrics(), /invalid agent task metrics/);
  }
  const overfullQueue = createYdbAgentTaskQueue(fakeSql(() => [[...Array(57)].map((_, index) => ({
    agent_key: 'technical', status: 'completed', count: index,
  }))]).sql);
  await assert.rejects(overfullQueue.getAgentTaskMetrics(), /invalid agent task metrics/);
});

test('safe task enqueue binds task values and writes a minimal empty payload', async () => {
  const { sql, calls } = fakeSql(() => [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  await queue.enqueueSafeTask('site_error_digest', '2026-11-20T03:30');
  const insert = calls.find(call => call.query.includes('INSERT INTO fam_agent_tasks'));
  assert.ok(insert);
  assert.ok(insert.values.includes('site_error_digest'));
  assert.ok(!insert.values.some(value => typeof value === 'string' && /student|email|message text/i.test(value)));
  assert.match(insert.query, /payload_json, result_summary/);
});

test('task claim filters to the safe allowlist and returns only task metadata', async () => {
  const { sql, calls } = fakeSql(query => query.includes('SELECT id, agent_key, task_type')
    ? [[{ id: '11111111-1111-4111-8111-111111111111', agent_key: 'quality', task_type: 'queue_health_check',
      approval_required: false, status: 'queued', attempt_count: 0, max_attempts: 3, available: true, lease_expired: true }]]
    : [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  const [claimed] = await queue.claimSafeTasks(2);
  assert.equal(claimed.task_type, 'queue_health_check');
  assert.equal(claimed.agent_key, 'quality');
  assert.equal(claimed.claim_token.length, 36);
  assert.equal(Object.hasOwn(claimed, 'payload'), false);
  const select = calls.find(call => call.query.includes('SELECT id, agent_key, task_type'));
  assert.match(select.query, /approval_required = false/);
  assert.match(select.query, /'queue_health_check'.*'daily_report_digest'.*'system_health_check'.*'site_error_digest'/);
  assert.equal(select.query.includes('payload_json'), false);
  const claimUpdate = calls.find(call => call.query.includes("UPDATE fam_agent_tasks SET status = Unwrap(CAST('claimed'"));
  assert.match(claimUpdate.query, /finished_at = CAST\(NULL AS Timestamp\?\)/,
    'a reclaimed task restarts its terminal-retention clock');
});

test('task finish rejects invalid inputs and refuses an expired or mismatched lease', async () => {
  let validLease = false;
  const { sql, calls } = fakeSql(query => query.includes('SELECT status, claimed_by, claim_token')
    ? [[{ status: 'claimed', claimed_by: 'fam-ru-safe-worker-v1', claim_token: '22222222-2222-4222-8222-222222222222', lease_valid: validLease }]]
    : [[]]);
  const queue = createYdbAgentTaskQueue(sql);
  const result = { id: '11111111-1111-4111-8111-111111111111', claimToken: '22222222-2222-4222-8222-222222222222',
    status: 'completed', summary: 'Агрегированная проверка завершена.' };
  assert.equal(await queue.finishSafeTask(result), false);
  validLease = true;
  assert.equal(await queue.finishSafeTask(result), true);
  assert.ok(calls.some(call => call.query.includes('INSERT INTO fam_agent_task_events') && call.values.includes(result.summary)));
  await assert.rejects(queue.finishSafeTask({ ...result, status: 'cancelled' }), /safe agent task result/);
  await assert.rejects(queue.finishSafeTask({ ...result, summary: 'x'.repeat(1001) }), /safe agent task result/);
});

test('inspector signal enqueue is bounded, deduplicated and creates an infrastructure audit task', async () => {
  let existing = false;
  let cooldown = false;
  let active = false;
  const { sql, calls } = fakeSql(query => {
    if (query.includes('SELECT outcome FROM fam_agent_inspector_signals')) return existing ? [[{ outcome: 'queued' }]] : [[]];
    if (query.includes('SELECT event_id FROM fam_agent_inspector_signals')) return cooldown ? [[{ event_id: 'old:event' }]] : [[]];
    if (query.includes('SELECT id FROM fam_agent_tasks') && query.includes("task_type = 'coder_patch_request'")) return active ? [[{ id: '33333333-3333-4333-8333-333333333333' }]] : [[]];
    if (query.includes('INSERT INTO fam_agent_tasks')) existing = true;
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);
  const accepted = await queue.enqueueInspectorSignal({
    signalCode: 'worker_queue_failure',
    eventId: 'ci:worker:queue',
    occurrences: 4,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.task_created, true);
  assert.equal(accepted.reason, 'queued');
  assert.ok(calls.some(call => call.query.includes('fam_agent_inspector_signals')));
  assert.ok(calls.some(call => call.values.includes(JSON.stringify({
    task_key: 'audit_agent_infrastructure',
    event_code: 'worker_queue_failure',
    page_area: 'agent_infrastructure',
    occurrences: 4,
  }))));
  await assert.rejects(queue.enqueueInspectorSignal({
    signalCode: 'unknown',
    eventId: 'ci:unknown',
    occurrences: 1,
  }), /inspector signal/);
  existing = false;
  active = true;
  const activeResult = await queue.enqueueInspectorSignal({
    signalCode: 'qwen_stuck_run',
    eventId: 'ci:qwen:stuck',
    occurrences: 2,
  });
  assert.deepEqual(activeResult, { ok: true, task_created: false, reason: 'coder_task_already_active' });
});

test('manual Qwen runtime smoke uses a separate INSPECTOR cooldown signature', async () => {
  const seenEvents = new Set();
  const queuedSignatures = new Set();
  const signatures = [];
  const { sql } = fakeSql((query, values) => {
    if (query.includes('SELECT outcome FROM fam_agent_inspector_signals')) {
      return seenEvents.has(values[0]) ? [[{ outcome: 'queued' }]] : [[]];
    }
    if (query.includes('SELECT event_id FROM fam_agent_inspector_signals')) {
      return queuedSignatures.has(values[0]) ? [[{ event_id: 'prior:queued' }]] : [[]];
    }
    if (query.includes('SELECT id FROM fam_agent_tasks') && query.includes("task_type = 'coder_patch_request'")) return [[]];
    if (query.includes('INSERT INTO fam_agent_inspector_signals')) {
      const eventId = values[0];
      const signature = values[2];
      const outcome = query.includes("'queued'") ? 'queued' : query.includes("'deduped'") ? 'deduped' : 'active_task';
      seenEvents.add(eventId);
      signatures.push({ eventId, signature, outcome });
      if (outcome === 'queued') queuedSignatures.add(signature);
    }
    return [[]];
  });
  const queue = createYdbAgentTaskQueue(sql);

  const regular = await queue.enqueueInspectorSignal({
    signalCode: 'synthetic_ci_workflow_failure', eventId: 'ci:synthetic:1', occurrences: 1,
  });
  const smoke = await queue.enqueueInspectorSignal({
    signalCode: 'synthetic_ci_workflow_failure', eventId: 'runtime_smoke:manual:1', occurrences: 1,
  });
  const repeatSmoke = await queue.enqueueInspectorSignal({
    signalCode: 'synthetic_ci_workflow_failure', eventId: 'runtime_smoke:manual:2', occurrences: 1,
  });

  assert.equal(regular.reason, 'queued');
  assert.equal(smoke.reason, 'queued', 'a prior CI signal must not suppress the manual smoke run');
  assert.deepEqual(repeatSmoke, { ok: true, task_created: false, reason: 'signal_cooldown' });
  assert.deepEqual(signatures, [
    { eventId: 'ci:synthetic:1', signature: 'synthetic_ci_workflow_failure', outcome: 'queued' },
    { eventId: 'runtime_smoke:manual:1', signature: 'synthetic_ci_workflow_failure:runtime_smoke', outcome: 'queued' },
    { eventId: 'runtime_smoke:manual:2', signature: 'synthetic_ci_workflow_failure:runtime_smoke', outcome: 'deduped' },
  ]);
});
