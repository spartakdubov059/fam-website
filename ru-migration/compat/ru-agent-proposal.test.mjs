import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { prepareRuAgentProposal, createLocalRuModel } from './ru-agent-proposal.mjs';
import { RU_PRESENTATION_REVIEW_PATHS, RU_CLIENT_RESILIENCE_REVIEW_PATHS } from './ru-agent-patch-review.mjs';
import { runRuAgentQueueTask, watchRuAgentQueue } from './ru-agent-queue-runner.mjs';
import { reviewRuAgentTask } from './ru-agent-independent-qa.mjs';
import { buildLegalConsultation } from '../app/backend/services/fam-legal-consultation.mjs';
import { createCoderTaskBridge } from '../app/backend/services/coder-task-bridge.mjs';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { RU_SANDBOX_TESTS, failedRuSandboxSuites, sanitizeRuSandboxSuites } from './ru-agent-sandbox-diagnostics.mjs';

test('sandbox diagnostics expose only fixed suite identifiers', () => {
  const output = `not ok 1 - private message\n  ---\n  location: '/workspace/${RU_SANDBOX_TESTS[0]}:12:4'\n  error: 'secret'\n  ...\n`
    + `not ok 2 - arbitrary\n  ---\n  location: '/workspace/private/secret.mjs:1:2'\n  ...\n`
    + `not ok 3 - another\n  ---\n  location: 'file:///workspace/${RU_SANDBOX_TESTS[2]}:8:1'\n  ...\n`;
  assert.deepEqual(failedRuSandboxSuites(output), [RU_SANDBOX_TESTS[0], RU_SANDBOX_TESTS[2]]);
  assert.deepEqual(sanitizeRuSandboxSuites(['secret', RU_SANDBOX_TESTS[0], RU_SANDBOX_TESTS[0]]), [RU_SANDBOX_TESTS[0]]);
  assert.deepEqual(failedRuSandboxSuites('error: secret'), []);
});

test('local model configuration rejects external destinations and unsafe model identifiers', () => {
  for (const endpoint of [
    'https://127.0.0.1:8080/v1/chat/completions',
    'http://localhost:8080/v1/chat/completions',
    'http://example.test:8080/v1/chat/completions',
    'http://127.0.0.1:8080/v1/chat/completions?token=x',
    'http://user@127.0.0.1:8080/v1/chat/completions',
    'http://127.0.0.1:8080/other',
  ]) assert.throws(() => createLocalRuModel({ enabled: true, endpoint }), /INVALID_LOCAL_MODEL_CONFIGURATION/);
  assert.throws(() => createLocalRuModel({ enabled: true, modelId: 'bad model' }), /INVALID_LOCAL_MODEL_CONFIGURATION/);
  assert.throws(() => createLocalRuModel({ enabled: false }), /LOCAL_MODEL_NOT_ENABLED/);
});

test('configured local model sends the selected ID and never follows redirects', async t => {
  let received, redirect = false, requests = 0;
  const server = createServer(async (req, res) => {
    requests++;
    if (redirect) { res.writeHead(302, { location: '/unexpected' }); return res.end(); }
    let body = '';
    for await (const chunk of req) body += chunk;
    received = { path: req.url, body: JSON.parse(body) };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ patch: '' }) } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions';
  const model = createLocalRuModel({ enabled: true, endpoint, modelId: 'local/Qwen-3.8',
    fetchImpl: (url, options) => {
      assert.equal(options.redirect, 'error');
      return fetch(url, options);
    } });
  assert.equal(await model({ taskKey: 'audit_accessibility', sources: [], guidance: {} }), '');
  assert.equal(received.path, '/v1/chat/completions');
  assert.equal(received.body.model, 'local/Qwen-3.8');
  redirect = true;
  await assert.rejects(model({ taskKey: 'audit_accessibility', sources: [], guidance: {} }));
  assert.equal(requests, 2, 'redirect must not trigger a second request');
});

test('developer watch processes sequentially, backs off and stops without issuing another claim', async () => {
  const controller = new AbortController(), waits = [], reports = [];
  let calls = 0;
  const result = await watchRuAgentQueue({ signal: controller.signal,
    async runOne() {
      calls++;
      if (calls === 1) return { ok: true, code: 'NO_AGENT_TASK' };
      if (calls === 2) throw Error('unavailable');
      return { ok: true, code: 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA' };
    },
    async wait(ms) { waits.push(ms); if (calls === 3) controller.abort(); },
    report(code) { reports.push(code); },
  });
  assert.equal(result.code, 'AGENT_WATCH_STOPPED');
  assert.equal(result.release_authorized, false);
  assert.deepEqual(waits, [15000, 60000, 1000]);
  assert.deepEqual(reports, ['NO_AGENT_TASK', 'AGENT_RUNNER_UNAVAILABLE', 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA']);
  assert.equal(calls, 3);
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ru-agent-proposal-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const path of [...RU_PRESENTATION_REVIEW_PATHS.slice(0, 2), ...RU_CLIENT_RESILIENCE_REVIEW_PATHS]) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), 'export const value = 1;\n');
  }
  git('init', '-q'); git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const path = RU_PRESENTATION_REVIEW_PATHS[0];
  const patch = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 2;\n`;
  return { cwd, revision, patch, git, branch: 'codex/ru-test', taskKey: 'audit_accessibility' };
}

test('legal guidance precedes model proposal and independent review leaves checkout untouched', async t => {
  const f = fixture(t);
  let called = 0;
  const result = await prepareRuAgentProposal({ ...f, model: async input => {
    called++;
    assert.equal(input.taskKey, f.taskKey);
    assert.equal(input.sources.length, 2);
    assert.ok(input.guidance.restrictions.length);
    return f.patch;
  } });
  assert.equal(called, 1);
  assert.equal(result.code, 'PROPOSAL_AWAITING_INDEPENDENT_QA');
  assert.equal(result.review.independent_qa_required, true);
  assert.equal(result.release_authorized, false);
  assert.equal(f.git('status', '--porcelain'), '');
});

test('invalid scope and revision never reach the model; unsafe patches never advance', async t => {
  const f = fixture(t);
  const never = async () => { throw Error('unexpected model invocation'); };
  assert.equal((await prepareRuAgentProposal({ ...f, taskKey: 'unknown', model: never })).code, 'INVALID_AGENT_TASK');
  assert.equal((await prepareRuAgentProposal({ ...f, revision: '0'.repeat(40), model: never })).code, 'REVISION_MISMATCH');
  assert.equal((await prepareRuAgentProposal({ ...f, model: async () => '' })).code, 'NO_PATCH_PROPOSED');
  const rejected = await prepareRuAgentProposal({ ...f, model: async () => f.patch.replaceAll('hero-carousel.js', 'auth.js') });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.release_authorized, false);
  assert.equal(f.git('status', '--porcelain'), '');
  assert.throws(() => createLocalRuModel(), /LOCAL_MODEL_NOT_ENABLED/);
});

test('one bounded correction can repair an in-scope patch, but cannot bypass review', async t => {
  const f = fixture(t);
  const malformed = f.patch.replace('-export const value = 1;', '-export const missing = 1;');
  const calls = [];
  const repaired = await prepareRuAgentProposal({ ...f, model: async input => {
    calls.push(input);
    return calls.length === 1 ? malformed : f.patch;
  } });
  assert.equal(repaired.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].correction, undefined);
  assert.deepEqual(calls[1].correction, { reason: 'PATCH_NOT_APPLICABLE', previous_patch: malformed });
  assert.equal(repaired.independent_qa_required, true);
  assert.equal(f.git('status', '--porcelain'), '');

  let attempts = 0;
  const exhausted = await prepareRuAgentProposal({ ...f, model: async () => { attempts++; return malformed; } });
  assert.equal(exhausted.code, 'PATCH_NOT_APPLICABLE');
  assert.equal(attempts, 2);
  attempts = 0;
  const forbidden = await prepareRuAgentProposal({ ...f, model: async () => {
    attempts++; return f.patch.replaceAll('hero-carousel.js', 'auth.js');
  } });
  assert.equal(forbidden.ok, false);
  assert.equal(attempts, 1, 'scope violations must never trigger automatic correction');
});

test('isolated preflight can request one correction and cannot replace independent QA', async t => {
  const f = fixture(t), calls = [];
  const result = await prepareRuAgentProposal({ ...f,
    model: async input => { calls.push(input); return f.patch; },
    preflight: async ({ revision, patch }) => calls.length === 1
      ? { ok: false, code: 'SANDBOX_REGRESSION_FAILED', failed_suites: [RU_SANDBOX_TESTS[0], 'secret'] }
      : { ok: true, code: 'SANDBOX_REGRESSION_PASSED', revision,
        patch_sha256: createHash('sha256').update(patch).digest('hex') },
  });
  assert.equal(result.ok, true);
  assert.equal(result.independent_qa_required, true);
  assert.equal(result.release_authorized, false);
  assert.deepEqual(calls[1].correction, { reason: 'SANDBOX_REGRESSION_FAILED', previous_patch: f.patch,
    failed_suites: [RU_SANDBOX_TESTS[0]] });
  let attempts = 0;
  const unavailable = await prepareRuAgentProposal({ ...f, model: async () => { attempts++; return f.patch; },
    preflight: async () => ({ ok: false, code: 'SANDBOX_QA_UNAVAILABLE' }) });
  assert.equal(unavailable.code, 'PREFLIGHT_NOT_CONFIRMED');
  assert.equal(attempts, 1);
  const mismatch = await prepareRuAgentProposal({ ...f, model: async () => f.patch,
    preflight: async () => ({ ok: true, code: 'SANDBOX_REGRESSION_PASSED', revision: '0'.repeat(40),
      patch_sha256: '0'.repeat(64) }) });
  assert.equal(mismatch.code, 'PREFLIGHT_NOT_CONFIRMED');
});

test('queue runner saves reviewed proposal before reporting generation and never approves QA', async t => {
  const f = fixture(t);
  const id = '12345678-1234-4234-8234-123456789012';
  const token = '22345678-1234-4234-8234-123456789012';
  const actions = [];
  const bridge = async body => {
    actions.push(body.action);
    if (body.action === 'claim') return { ok: true, task: { id, claim_token: token,
      task_key: f.taskKey, event_code: 'js_runtime', legal_archive_entry_digest: 'a'.repeat(64),
      legal_consultation: buildLegalConsultation({ scope: 'FAM_RU', branch: f.branch, revision: f.revision,
        taskKey: f.taskKey, taskEventCode: 'js_runtime', changedFiles: [] }) } };
    if (body.action === 'start') return { ok: true, started: true };
    if (body.action === 'advance') { assert.equal(body.stage, 'model_generated'); return { ok: true, advanced: true }; }
    throw Error('unexpected action');
  };
  const result = await runRuAgentQueueTask({ ...f, bridge, model: async () => f.patch,
    saveProposal: async ({ proposal }) => { actions.push('save'); assert.equal(proposal.patch, f.patch); return true; } });
  assert.equal(result.code, 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA');
  assert.deepEqual(actions, ['claim', 'start', 'save', 'advance']);
  assert.equal(result.release_authorized, false);
  actions.length = 0;
  const unsaved = await runRuAgentQueueTask({ ...f, bridge, model: async () => f.patch, saveProposal: async () => false });
  assert.equal(unsaved.code, 'AGENT_ARTIFACT_NOT_SAVED');
  assert.deepEqual(actions, ['claim', 'start']);
});

test('model outage is reported as a retryable failure while scope violations remain blocked', async t => {
  const f = fixture(t);
  const finishes = [];
  const bridge = async body => {
    if (body.action === 'claim') return { ok: true, task: {
      id: '12345678-1234-4234-8234-123456789012', claim_token: '22345678-1234-4234-8234-123456789012',
      task_key: f.taskKey, event_code: 'js_runtime', legal_archive_entry_digest: 'a'.repeat(64),
      legal_consultation: buildLegalConsultation({ scope: 'FAM_RU', branch: f.branch, revision: f.revision,
        taskKey: f.taskKey, taskEventCode: 'js_runtime', changedFiles: [] }) } };
    if (body.action === 'start') return { ok: true, started: true };
    if (body.action === 'finish') { finishes.push(body.result_code); return { ok: true, saved: true }; }
    assert.fail('failure must never advance to QA');
  };
  const unavailable = await runRuAgentQueueTask({ ...f, bridge, model: async () => { throw Error('offline'); },
    saveProposal: async () => assert.fail('no artifact on failure') });
  assert.equal(unavailable.code, 'LOCAL_MODEL_UNAVAILABLE');
  const blocked = await runRuAgentQueueTask({ ...f, bridge,
    model: async () => f.patch.replaceAll(RU_PRESENTATION_REVIEW_PATHS[0], 'ru-migration/app/web/auth.js'),
    saveProposal: async () => assert.fail('no artifact on failure') });
  assert.equal(blocked.ok, false);
  assert.deepEqual(finishes, ['model_failed', 'model_blocked']);
});

test('runner uses the actual authenticated bridge over loopback', async t => {
  const f = fixture(t);
  const actions = [];
  const id = '12345678-1234-4234-8234-123456789012';
  const claimToken = '22345678-1234-4234-8234-123456789012';
  const queue = {
    claimSafeCoderTask: async () => ({ id, claim_token: claimToken, task_key: f.taskKey,
      event_code: 'js_runtime', page_area: 'other', occurrences: 1 }),
    finishSafeCoderTask: async () => true, releaseSafeCoderTask: async () => true,
    getAgentTaskQueueHealth: async () => ({}), heartbeatSafeCoderTask: async () => true,
    startSafeCoderTask: async () => { actions.push('start'); return true; },
    advanceSafeCoderTask: async ({ stage }) => { actions.push(stage); return true; },
  };
  const token = 'synthetic-test-token-'.repeat(3);
  const handler = createCoderTaskBridge({ queue, token, legalDecisionArchive: {
    append: async () => ({ ok: true, entry_digest: 'a'.repeat(64) }),
  } });
  const server = createServer(async (req, res) => {
    const result = await handler(req);
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const bridge = async body => {
    const response = await fetch('http://127.0.0.1:' + server.address().port, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fam-agent-token': token }, body: JSON.stringify(body) });
    return response.json();
  };
  const result = await runRuAgentQueueTask({ ...f, bridge, model: async () => f.patch,
    saveProposal: async () => { actions.push('save'); return true; } });
  assert.equal(result.code, 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA');
  assert.deepEqual(actions, ['start', 'save', 'model_generated']);
  assert.equal(result.task_id, id);
});

test('independent QA rejects a substituted patch before contacting the bridge', async () => {
  let called = false;
  const result = await reviewRuAgentTask({ taskId: '12345678-1234-4234-8234-123456789012',
    claimToken: '22345678-1234-4234-8234-123456789012', patch: 'changed',
    expectedPatchSha256: 'a'.repeat(64), bridge: async () => { called = true; } });
  assert.equal(result.code, 'INVALID_QA_SUBJECT');
  assert.equal(called, false);
});

test('client resilience proposals receive only recovery UI and cannot modify identity or presentation files', async t => {
  const f = fixture(t);
  const path = RU_CLIENT_RESILIENCE_REVIEW_PATHS[0];
  const patch = f.patch.replaceAll(RU_PRESENTATION_REVIEW_PATHS[0], path);
  const result = await prepareRuAgentProposal({ ...f, taskKey: 'audit_client_resilience',
    model: async input => {
      assert.deepEqual(input.sources.map(s => s.path), RU_CLIENT_RESILIENCE_REVIEW_PATHS);
      assert.ok(input.guidance.restrictions.length);
      return patch;
    } });
  assert.equal(result.code, 'PROPOSAL_AWAITING_INDEPENDENT_QA');
  assert.deepEqual(result.review.paths, [path]);
  for (const forbidden of [RU_PRESENTATION_REVIEW_PATHS[0], 'ru-migration/app/web/auth.js']) {
    const rejected = await prepareRuAgentProposal({ ...f, taskKey: 'audit_client_resilience',
      model: async () => patch.replaceAll(path, forbidden) });
    assert.equal(rejected.ok, false);
  }
  assert.equal(f.git('status', '--porcelain'), '');
});
