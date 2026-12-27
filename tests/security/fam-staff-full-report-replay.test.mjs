import test from 'node:test';
import assert from 'node:assert/strict';
import { main, REPORT_MARKER } from '../../scripts/fam-agent-governance.mjs';

// Run the actual report entry point with synthetic GitHub responses. No network,
// bridge credentials, issue writes or model dispatch are available in this test.
async function replayReport({ failRequired = false, bridge = false, reservationFails = false, approved = false } = {}) {
  const keys = ['GH_TOKEN', 'GITHUB_REPOSITORY', 'GITHUB_REF', 'GITHUB_EVENT_NAME',
    'GITHUB_RUN_ID', 'GITHUB_STEP_SUMMARY', 'FAM_AGENT_BRIDGE_URL',
    'FAM_AGENT_WORKER_TOKEN', 'FAM_INSPECTOR_SYNTHETIC_SIGNAL', 'FAM_QWEN_AUTONOMY_APPROVED'];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const originalExitCode = process.exitCode;
  const calls = [];
  const bridgeActions = [];
  let report;
  try {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, { GH_TOKEN: 'synthetic-only', GITHUB_REPOSITORY: 'example/team',
      GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '123' });
    if (approved) process.env.FAM_QWEN_AUTONOMY_APPROVED = "true";
    if (bridge) Object.assign(process.env, { FAM_AGENT_BRIDGE_URL: 'https://bridge.example.invalid',
      FAM_AGENT_WORKER_TOKEN: 'synthetic-only-token' });
    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input);
      const method = options.method || 'GET';
      if (bridge && url.origin === 'https://bridge.example.invalid' && method === 'POST') {
        const action = JSON.parse(options.body).action;
        bridgeActions.push(action);
        const responses = {
          health: { ok: true, queue: { queued: 0, claimed: 0, in_progress: 0, failed_last_24h: 0, expired_leases: 1, oldest_queued_minutes: 0 } },
          metrics: { ok: true, metrics: [{ agent_key: 'technical', status: 'completed', count: 2 }] },
          owner_pr_observations: { ok: true, rows: [] },
          staff_handoff_evidence: { ok: true, rows: ['orchestrator', 'safety', 'legal', 'growth'].map(role_key => ({ role_key, observed: null })) },
          staff_deadlines: { ok: true, rows: [] },
          reserve_owner_dispatch: { ok: true, reserved: false },
          reserve_inspector_dispatch: { ok: true, reserved: true },
          inspector_enqueue: { ok: true, task_created: true, reason: 'created', task_id: '123e4567-e89b-42d3-a456-426614174000' },
        };
        if (action === 'reserve_owner_dispatch' && reservationFails) throw new Error('synthetic_timeout');
        return Object.hasOwn(responses, action) ? Response.json(responses[action]) : new Response(null, { status: 503 });
      }
      calls.push({ method, path: url.pathname });
      if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith('/repos/example/team/')) {
        throw new Error('unexpected_destination');
      }
      const path = url.pathname.replace('/repos/example/team', '');
      if (method === 'POST' && path === '/actions/workflows/fam-codex-developer.yml/dispatches' && bridge) return new Response(null, { status: 204 });
      if (method === 'PATCH' && path === '/issues/82') {
        report = JSON.parse(options.body).body;
        return Response.json({ number: 82 });
      }
      if (method !== 'GET') throw new Error('unexpected_write');
      if (path === '/pulls') return failRequired ? new Response(null, { status: 503 }) : Response.json([]);
      if (/^\/actions\/workflows\/[^/]+\/runs$/.test(path)) return Response.json({ workflow_runs: [] });
      if (path === '/issues') return Response.json([{ number: 82,
        title: 'FAM: контроль конфликтов, работоспособности и найма агентов',
        body: REPORT_MARKER, user: { login: 'example' } }]);
      throw new Error('unexpected_read');
    };
    await main();
    return { calls, bridgeActions, report, exitCode: process.exitCode };
  } finally {
    globalThis.fetch = originalFetch;
    process.exitCode = originalExitCode;
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
}

test('full report records unavailable staff evidence without dispatching', async () => {
  const { calls, report, exitCode } = await replayReport();
  assert.ok(report?.includes(REPORT_MARKER));
  assert.match(report, /Юрист/);
  assert.match(report, /Советник по развитию/);
  assert.match(report, /Данные недоступны|данные недоступны|недостаточно данных/);
  assert.equal(exitCode, undefined);
  assert.deepEqual(calls.filter(call => call.method !== 'GET'), [{ method: 'PATCH', path: '/repos/example/team/issues/82' }]);
});

test('missing required evidence publishes an incomplete report and stops dispatch', async () => {
  const { calls, report, exitCode } = await replayReport({ failRequired: true });
  assert.match(report, /Недоступны обязательные данные GitHub/);
  assert.match(report, /постановка и запуск заданий в этом цикле остановлены/);
  assert.equal(exitCode, 1);
  assert.deepEqual(calls.filter(call => call.method !== 'GET'), [{ method: 'PATCH', path: '/repos/example/team/issues/82' }]);
});


test('confirmed queue failure passes through bounded inspector dispatch and report', async () => {
  const { calls, bridgeActions, report } = await replayReport({ bridge: true, approved: true });
  assert.ok(bridgeActions.includes('inspector_enqueue'));
  assert.equal(bridgeActions.filter(a => a === 'reserve_inspector_dispatch').length, 1);
  assert.equal(calls.filter(c => c.method === 'POST').length, 1);
  assert.match(report, /Qwen workflow запущен/);
  assert.match(report, /истёкшей арендой/);
  assert.doesNotMatch(report, /Автоматическая постановка не запускалась/);
});

test('uncertain owner reservation prevents a second model dispatch', async () => {
  const { calls, bridgeActions, report } = await replayReport({ bridge: true, reservationFails: true, approved: true });
  assert.ok(bridgeActions.includes('inspector_enqueue'));
  assert.ok(!bridgeActions.includes('reserve_inspector_dispatch'));
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  assert.match(report, /не подтверждена/);
});

test('report continues without reserving or dispatching unapproved Qwen', async () => {
  const { calls, bridgeActions, report } = await replayReport({ bridge: true });
  assert.ok(report?.includes(REPORT_MARKER));
  assert.ok(!bridgeActions.some(action => /^(reserve_.*dispatch|inspector_enqueue)$/.test(action)));
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
});
