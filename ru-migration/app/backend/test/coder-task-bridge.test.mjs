import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoderTaskBridge } from '../services/coder-task-bridge.mjs';
import { buildLegalConsultation } from '../services/fam-legal-consultation.mjs';

const token = 'local-worker-token-that-is-at-least-32-bytes-long';
const claimContext = { action: 'claim', target_branch: 'codex/fam-ru-synthetic-test', target_revision: 'a'.repeat(40) };
const claimRequest = () => request(claimContext);
const lifecycleStub = { startSafeCoderTask: async () => false, heartbeatSafeCoderTask: async () => false,
  advanceSafeCoderTask: async () => false, releaseSafeCoderTask: async () => true };
const archiveReceipt = { ok: true, code: 'ARCHIVED', entry_digest: 'c'.repeat(64), duplicate: false };
const archiveStub = { append: async () => archiveReceipt };
function request(body, headers = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  return { method: 'POST', headers: { 'content-length': String(bytes.length), 'x-fam-agent-token': token, ...headers },
    async *[Symbol.asyncIterator]() { yield bytes; } };
}
function withoutDiagnostic(result) {
  assert.match(result.body.diagnostic_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(result.headers['x-fam-diagnostic-id'], result.body.diagnostic_id);
  const { diagnostic_id: _diagnosticId, ...body } = result.body;
  return { status: result.status, body };
}

test('coder bridge is closed without a strong worker token and rejects browser origins', async () => {
  let claims = 0;
  const queue = { ...lifecycleStub, claimSafeCoderTask: async () => { claims++; return null; }, finishSafeCoderTask: async () => false,
    getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0, failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }) };
  const unavailable = await createCoderTaskBridge({ queue, token: 'short' })(claimRequest());
  assert.equal(withoutDiagnostic(unavailable).status, 503);
  const bridge = createCoderTaskBridge({ queue, token, legalDecisionArchive: archiveStub });
  assert.equal((await bridge(request({ action: 'claim' }))).status, 400);
  assert.equal((await bridge(request({ ...claimContext, target_branch: '../main' }))).status, 400);
  assert.equal(claims, 0, 'missing or unsafe target metadata must not consume a queued task');
  assert.equal((await bridge(request(claimContext, { origin: 'https://example.test' }))).status, 403);
  assert.equal((await bridge(request(claimContext, { 'x-fam-agent-token': 'wrong-token' }))).status, 401);
  assert.equal((await bridge({ ...claimRequest(), method: 'GET' })).status, 405);
});

test('coder bridge returns only the allowlisted aggregate task shape and finishes with lease token', async () => {
  const calls = [];
  const queue = {
    ...lifecycleStub,
    getAgentTaskQueueHealth: async () => ({ queued: 1, claimed: 2, in_progress: 3, awaiting_approval: 7, failed_last_24h: 4, expired_leases: 5, oldest_queued_minutes: 6 }),
    claimSafeCoderTask: async input => {
      calls.push(['claim', input]);
      return { id: '11111111-1111-4111-8111-111111111111', task_key: 'audit_frontend_runtime',
        event_code: 'js_runtime', page_area: 'other', occurrences: 5,
        claim_token: '22222222-2222-4222-8222-222222222222', private_text: 'must not escape' };
    },
    finishSafeCoderTask: async input => { calls.push(['finish', input]); return true; },
  };
  const bridge = createCoderTaskBridge({ queue, token, legalDecisionArchive: archiveStub });
  const claimed = await bridge(claimRequest());
  const expectedLegalConsultation = buildLegalConsultation({ scope: 'FAM_RU',
    branch: claimContext.target_branch, revision: claimContext.target_revision, changedFiles: [],
    taskKey: 'audit_frontend_runtime', taskEventCode: 'js_runtime' });
  assert.deepEqual(withoutDiagnostic(claimed).body, { ok: true, task: {
    id: '11111111-1111-4111-8111-111111111111', task_key: 'audit_frontend_runtime',
    event_code: 'js_runtime', page_area: 'other', occurrences: 5,
    claim_token: '22222222-2222-4222-8222-222222222222', legal_consultation: expectedLegalConsultation,
    legal_archive_entry_digest: archiveReceipt.entry_digest,
  } });
  const finished = await bridge(request({ action: 'finish', task_id: '11111111-1111-4111-8111-111111111111',
    claim_token: '22222222-2222-4222-8222-222222222222', result_code: 'model_no_patch' }));
  assert.deepEqual(withoutDiagnostic(finished).body, { ok: true, saved: true });
  assert.equal(calls[0][1].workerId, 'fam-agent-qwen-coder-v1');
  assert.equal(calls[1][1].resultCode, 'model_no_patch');
  assert.equal((await bridge(request({ action: 'finish', task_id: '11111111-1111-4111-8111-111111111111',
    claim_token: '22222222-2222-4222-8222-222222222222', result_code: 'model_completed' }))).status, 400);
  assert.equal((await bridge(request({ ...claimContext, extra: true }))).status, 400);
  assert.equal((await bridge(request({ action: 'finish', task_id: 'not-a-uuid',
    claim_token: '22222222-2222-4222-8222-222222222222', result_code: 'model_no_patch' }))).status, 400);
});

test('coder bridge returns a claimed task to the queue when its legal advice cannot be archived', async () => {
  const releases = [];
  const queue = { ...lifecycleStub,
    getAgentTaskQueueHealth: async () => ({ queued: 1, claimed: 0, in_progress: 0, awaiting_approval: 0,
      failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }),
    claimSafeCoderTask: async () => ({ id: '11111111-1111-4111-8111-111111111111',
      task_key: 'audit_frontend_runtime', event_code: 'js_runtime', page_area: 'other', occurrences: 1,
      claim_token: '22222222-2222-4222-8222-222222222222' }),
    finishSafeCoderTask: async () => false,
    releaseSafeCoderTask: async input => { releases.push(input); return true; },
  };
  const failingArchive = { append: async () => ({ ok: false, code: 'ARCHIVE_WRITE_FAILED' }) };
  const result = await createCoderTaskBridge({ queue, token, legalDecisionArchive: failingArchive })(claimRequest());
  assert.equal(result.status, 503);
  assert.deepEqual(withoutDiagnostic(result).body, { ok: false, error: 'legal_archive_write_failed' });
  assert.deepEqual(releases, [{ id: '11111111-1111-4111-8111-111111111111',
    workerId: 'fam-agent-qwen-coder-v1', claimToken: '22222222-2222-4222-8222-222222222222' }]);
  const missing = await createCoderTaskBridge({ queue, token })(claimRequest());
  assert.equal(missing.status, 503);
  assert.equal(withoutDiagnostic(missing).body.error, 'legal_archive_unavailable');
  assert.equal(releases.length, 2);
});

test('invalid claimed task is blocked when its lease can be identified', async () => {
  const finishes = [];
  const queue = { ...lifecycleStub,
    claimSafeCoderTask: async () => ({ id: '11111111-1111-4111-8111-111111111111',
      claim_token: '22222222-2222-4222-8222-222222222222', task_key: 'unknown',
      event_code: 'js_runtime', page_area: 'other', occurrences: 1 }),
    finishSafeCoderTask: async input => { finishes.push(input); return true; },
    getAgentTaskQueueHealth: async () => ({}),
    releaseSafeCoderTask: async () => assert.fail('invalid tasks must not be requeued'),
  };
  const result = await createCoderTaskBridge({ queue, token, legalDecisionArchive: archiveStub })(claimRequest());
  assert.equal(result.status, 502);
  assert.deepEqual(finishes, [{ id: '11111111-1111-4111-8111-111111111111',
    workerId: 'fam-agent-qwen-coder-v1', claimToken: '22222222-2222-4222-8222-222222222222', resultCode: 'model_blocked' }]);
});

test('coder bridge exposes only bounded aggregate queue health to the authenticated control tower', async () => {
  let reads = 0;
  const health = { queued: 4, claimed: 1, in_progress: 2, awaiting_approval: 5, failed_last_24h: 3, expired_leases: 0, oldest_queued_minutes: 17 };
  const queue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => { reads++; return { ...health, private_task_text: 'never returned' }; },
    claimSafeCoderTask: async () => null, finishSafeCoderTask: async () => false };
  const bridge = createCoderTaskBridge({ queue, token });
  const result = await bridge(request({ action: 'health' }));
  assert.equal(result.status, 200);
  assert.deepEqual(withoutDiagnostic(result).body, { ok: true, queue: health });
  assert.equal(reads, 1);
  assert.equal((await bridge(request({ action: 'health', extra: true }))).status, 400);
  assert.equal((await bridge(request({ action: 'health' }, { 'x-fam-agent-token': 'invalid' }))).status, 401);

  for (const invalid of [null, { ...health, queued: -1 }, { ...health, failed_last_24h: 10_000_001 }]) {
    const invalidQueue = { ...queue, getAgentTaskQueueHealth: async () => invalid };
    const invalidResult = await createCoderTaskBridge({ queue: invalidQueue, token })(request({ action: 'health' }));
    assert.equal(invalidResult.status, 502);
  }
});

test('coder bridge returns only fixed aggregate agent task metrics', async () => {
  const metrics = [{ agent_key: 'technical', status: 'awaiting_approval', count: 12 }];
  let reads = 0;
  const queue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0,
    failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }), getAgentTaskMetrics: async () => { reads++; return metrics; },
    claimSafeCoderTask: async () => null, finishSafeCoderTask: async () => false };
  const bridge = createCoderTaskBridge({ queue, token });
  assert.deepEqual(withoutDiagnostic(await bridge(request({ action: 'metrics' }))), { status: 200, body: { ok: true, metrics } });
  assert.equal(reads, 1);
  assert.equal((await bridge(request({ action: 'metrics', extra: true }))).status, 400);
  for (const invalid of [
    [{ agent_key: 'unknown', status: 'completed', count: 1 }],
    [{ agent_key: 'technical', status: 'completed', count: 1, payload: 'private' }],
    [{ agent_key: 'technical', status: 'completed', count: 10_000_001 }],
  ]) {
    const invalidQueue = { ...queue, getAgentTaskMetrics: async () => invalid };
    const result = await createCoderTaskBridge({ queue: invalidQueue, token })(request({ action: 'metrics' }));
    assert.equal(result.status, 502);
  }
});

test('coder bridge returns every supported technical event and rejects unknown event codes', async () => {
  const cases = [
    ['js_runtime', 'audit_frontend_runtime'],
    ['unhandled_rejection', 'audit_frontend_runtime'],
    ['listings_load_failed', 'audit_client_resilience'],
    ['notifications_load_failed', 'audit_client_resilience'],
    ['database_request_failed', 'audit_client_resilience'],
    ['auth_backend_failed', 'audit_client_resilience'],
  ];
  for (const [event_code, task_key] of cases) {
    const queue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0, failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }), claimSafeCoderTask: async () => ({
      id: '11111111-1111-4111-8111-111111111111', claim_token: '22222222-2222-4222-8222-222222222222',
      task_key, event_code, page_area: 'other', occurrences: 3,
    }), finishSafeCoderTask: async () => true };
    const result = await createCoderTaskBridge({ queue, token, legalDecisionArchive: archiveStub })(claimRequest());
    assert.equal(result.status, 200, event_code);
    assert.equal(result.body.task.event_code, event_code);
    assert.equal(result.body.task.task_key, task_key);
  }
  const invalidQueue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0, failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }), claimSafeCoderTask: async () => ({
    id: '11111111-1111-4111-8111-111111111111', claim_token: '22222222-2222-4222-8222-222222222222',
    task_key: 'audit_client_resilience', event_code: 'unlisted_event', page_area: 'other', occurrences: 3,
  }), finishSafeCoderTask: async () => true };
  assert.equal((await createCoderTaskBridge({ queue: invalidQueue, token })(claimRequest())).status, 502);
});

test('coder bridge accepts only bounded inspector infrastructure signals', async () => {
  const calls = [];
  const queue = {
    ...lifecycleStub,
    getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0, failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }),
    claimSafeCoderTask: async () => null,
    finishSafeCoderTask: async () => true,
    enqueueInspectorSignal: async input => { calls.push(input); return { ok: true, task_created: true, task_id: '11111111-1111-4111-8111-111111111111', reason: 'queued' }; },
  };
  const bridge = createCoderTaskBridge({ queue, token });
  const accepted = await bridge(request({
    action: 'inspector_enqueue',
    signal_code: 'worker_queue_failure',
    event_id: 'ci:worker:queue',
    occurrences: 3,
  }));
  assert.deepEqual(calls, [{ signalCode: 'worker_queue_failure', eventId: 'ci:worker:queue', occurrences: 3 }]);
  assert.equal(accepted.status, 200);
  assert.equal(withoutDiagnostic(accepted).body.task_created, true);
  assert.equal((await bridge(request({
    action: 'inspector_enqueue',
    signal_code: 'worker_queue_failure',
    event_id: 'invalid event id',
    occurrences: 3,
  }))).status, 400);
  assert.equal((await bridge(request({
    action: 'inspector_enqueue',
    signal_code: 'worker_queue_failure',
    event_id: 'ci:worker:queue',
    occurrences: 1001,
  }))).status, 400);
});

test('coder bridge exposes bounded lease lifecycle actions only for the active claim token', async () => {
  const calls = [];
  const id = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const queue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0, failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }),
    claimSafeCoderTask: async () => null, finishSafeCoderTask: async () => false,
    startSafeCoderTask: async input => { calls.push(['start', input]); return true; },
    heartbeatSafeCoderTask: async input => { calls.push(['heartbeat', input]); return true; },
    advanceSafeCoderTask: async input => { calls.push(['advance', input]); return true; } };
  const qaToken = 'independent-qa-token-with-at-least-32-bytes';
  const bridge = createCoderTaskBridge({ queue, token, qaToken });
  const qaRequest = body => request(body, { 'x-fam-agent-token': qaToken });
  const base = { task_id: id, claim_token: claimToken };
  assert.deepEqual(withoutDiagnostic(await bridge(request({ action: 'start', ...base }))).body, { ok: true, started: true });
  assert.deepEqual(withoutDiagnostic(await bridge(request({ action: 'heartbeat', ...base }))).body, { ok: true, renewed: true });
  assert.equal((await bridge(request({ action: 'advance', ...base, stage: 'qa_passed' }))).status, 403);
  assert.equal((await bridge(request({ action: 'advance', ...base, stage: 'qa_failed' }))).status, 403);
  assert.equal((await bridge(qaRequest({ action: 'start', ...base }))).status, 403);
  assert.equal((await bridge(qaRequest({ action: 'advance', ...base, stage: 'model_generated' }))).status, 403);
  assert.deepEqual(withoutDiagnostic(await bridge(qaRequest({ action: 'advance', ...base, stage: 'qa_passed', patch_sha256: 'a'.repeat(64) }))).body,
    { ok: true, advanced: true });
  assert.equal(calls[2][1].reviewerId, 'fam-ru-independent-qa-v1');
  const shared = createCoderTaskBridge({ queue, token, qaToken: token });
  assert.equal((await shared(request({ action: 'advance', ...base, stage: 'qa_passed' }))).status, 403);
  assert.equal((await bridge(request({ action: 'advance', ...base, stage: 'pr_created' }))).status, 400);
  const prEvidence = { pr_number: 42, pr_url: 'https://github.com/spartakdubov059/fam-website/pull/42',
    commit_sha: '0123456789abcdef0123456789abcdef01234567' };
  assert.deepEqual(withoutDiagnostic(await bridge(request({ action: 'advance', ...base, stage: 'pr_created', ...prEvidence }))).body,
    { ok: true, advanced: true });
  assert.deepEqual(calls.map(([action]) => action), ['start', 'heartbeat', 'advance', 'advance']);
  assert.ok(calls.every(([, input]) => input.workerId === 'fam-agent-qwen-coder-v1' && input.claimToken === claimToken));
  assert.equal(calls[2][1].prNumber, undefined);
  assert.equal(calls[3][1].prNumber, 42);
  assert.equal(calls[3][1].prUrl, prEvidence.pr_url);
  assert.equal(calls[3][1].commitSha, prEvidence.commit_sha);
  assert.equal((await bridge(request({ action: 'start', ...base, extra: true }))).status, 400);
  assert.equal((await bridge(request({ action: 'advance', ...base, stage: 'model_generated', pr_number: 42 }))).status, 400);
  assert.equal((await bridge(request({ action: 'advance', ...base, stage: 'pr_created', ...prEvidence,
    pr_url: 'https://github.com/attacker/repo/pull/42' }))).status, 400);
  assert.equal((await bridge(request({ action: 'advance', ...base, stage: 'pr_created', ...prEvidence,
    commit_sha: 'not-a-revision' }))).status, 400);
});

test('coder bridge failure diagnostics omit task ids, tokens, and raw queue errors', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const claimToken = '22222222-2222-4222-8222-222222222222';
  const secretError = 'connection failed: private database endpoint and credential';
  const queue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0,
    failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }), claimSafeCoderTask: async () => null,
    finishSafeCoderTask: async () => { throw new Error(secretError); } };
  const messages = [];
  const originalError = console.error;
  console.error = (...args) => messages.push(args.join(' '));
  try {
    const result = await createCoderTaskBridge({ queue, token })(request({ action: 'finish', task_id: id,
      claim_token: claimToken, result_code: 'model_no_patch' }));
    assert.equal(result.status, 500);
    assert.equal(result.body.error_code, 'bridge_execution_failed');
    assert.equal(result.body.stage, 'finish');
    assert.equal(result.headers['x-fam-diagnostic-id'], result.body.diagnostic_id);
  } finally {
    console.error = originalError;
  }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /"stage":"finish"/);
  assert.match(messages[0], /"error_code":"bridge_execution_failed"/);
  assert.doesNotMatch(messages[0], new RegExp(id));
  assert.doesNotMatch(messages[0], new RegExp(claimToken));
  assert.doesNotMatch(messages[0], /private database endpoint|credential/);
  assert.doesNotMatch(messages[0], new RegExp(token));
});

test('coder bridge returns a safe diagnostic when the request stream fails', async () => {
  const queue = { ...lifecycleStub, getAgentTaskQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0, awaiting_approval: 0,
    failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 }), claimSafeCoderTask: async () => null,
    finishSafeCoderTask: async () => false };
  const req = { ...request({}), async *[Symbol.asyncIterator]() { throw new Error('private request stream detail'); } };
  const messages = [];
  const originalError = console.error;
  console.error = (...args) => messages.push(args.join(' '));
  try {
    const result = await createCoderTaskBridge({ queue, token })(req);
    assert.equal(result.status, 400);
    assert.equal(result.body.error_code, 'request_body_read_failed');
    assert.equal(result.headers['x-fam-diagnostic-id'], result.body.diagnostic_id);
  } finally {
    console.error = originalError;
  }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /"stage":"request_body"/);
  assert.doesNotMatch(messages[0], /private request stream detail/);
});


test('inspector rejects unknown signals before invoking the repository and refuses untrusted result fields',async()=>{
 let calls=0,result={ok:true,task_created:false,reason:'duplicate_event'};
 const queue={...lifecycleStub,getAgentTaskQueueHealth:async()=>({}),claimSafeCoderTask:async()=>null,finishSafeCoderTask:async()=>false,enqueueInspectorSignal:async()=>{calls++;return result;}};
 const bridge=createCoderTaskBridge({queue,token});
 const input={action:'inspector_enqueue',signal_code:'worker_queue_failure',event_id:'ci:synthetic:guard',occurrences:3};
 assert.equal((await bridge(request({...input,signal_code:'unknown'}))).status,400);assert.equal(calls,0);
 assert.equal((await bridge(request(input))).status,200);
 for(const invalid of [{ok:true,task_created:true,reason:'queued',task_id:'not-a-uuid'},{ok:true,task_created:false,reason:'unapproved arbitrary reason'},{ok:true,task_created:false,reason:'duplicate_event',task_id:'11111111-1111-4111-8111-111111111111'},{ok:true,task_created:'true',reason:'queued'}]){result=invalid;const r=await bridge(request(input));assert.equal(r.status,502);assert.equal(r.body.error,'invalid_inspector_result');assert.equal(Object.hasOwn(r.body,'task_id'),false);}
});
