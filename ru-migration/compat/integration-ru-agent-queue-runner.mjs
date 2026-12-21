import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuArtifactBroker, createRuArtifactClient } from './ru-agent-artifact-broker.mjs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbAgentTaskQueue } from '../app/backend/repositories/ydb-agent-task-queue.mjs';
import { createCoderTaskBridge } from '../app/backend/services/coder-task-bridge.mjs';
import { createYdbLegalDecisionArchive } from '../app/backend/services/fam-legal-decision-archive.mjs';
import { runRuAgentQueueTask } from './ru-agent-queue-runner.mjs';

if (process.env.FAM_RU_SYNTHETIC_AGENT_QUEUE !== '1') throw Error('disposable_synthetic_database_required');
const port = Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT || 2136);
if (!Number.isInteger(port) || port < 2136 || port > 2199) throw Error('invalid_synthetic_database_port');
const driver = new Driver('grpc://127.0.0.1:' + port + '/local', { 'ydb.sdk.enable_discovery': false });
let server, artifactDir, artifactServer;
try {
  await driver.ready();
  const sql = query(driver);
  const queue = createYdbAgentTaskQueue(sql);
  const archive = createYdbLegalDecisionArchive(sql);
  // The slot identifies the synthetic task. Other integration tests may use
  // the current quarter-hour in the same disposable database.
  const slot = '2099-01-01T00:00';
  await sql`INSERT INTO fam_site_error_counts (hour_bucket, event_code, page_area, event_count, created_at, updated_at)
    VALUES (CurrentUtcTimestamp(), 'js_runtime', 'other', Unwrap(CAST(3 AS Uint32)), CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
  const enqueued = await queue.enqueueSafeCoderTask(slot);
  assert.equal(enqueued.created, true);
  const token = randomBytes(32).toString('hex');
  const qaToken = randomBytes(32).toString('hex');
  const handler = createCoderTaskBridge({ queue, token, qaToken, legalDecisionArchive: archive });
  server = createServer(async (req, res) => {
    const result = await handler(req);
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const bridge = async (body, credential = token) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fam-agent-token': credential }, body: JSON.stringify(body) });
    return response.json();
  };
  const cwd = process.cwd();
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const path = 'ru-migration/app/web/hero-carousel.js';
  const patch = 'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path
    + '\n@@ -1,1 +1,2 @@\n+// Synthetic queue rehearsal\n function node(document, label, index) {\n';
  let saved;
  artifactDir = mkdtempSync(join(tmpdir(), 'ru-agent-handoff-'));
  const artifactWriterToken = randomBytes(32).toString('hex'), artifactReaderToken = randomBytes(32).toString('hex');
  artifactServer = createRuArtifactBroker({ directory: artifactDir, writerToken: artifactWriterToken, readerToken: artifactReaderToken });
  await new Promise(resolve => artifactServer.listen(0, '127.0.0.1', resolve));
  const artifactUrl = 'http://127.0.0.1:' + artifactServer.address().port;
  const writer = createRuArtifactClient({ url: artifactUrl, token: artifactWriterToken });
  const readerClient = createRuArtifactClient({ url: artifactUrl, token: artifactReaderToken });
  const result = await runRuAgentQueueTask({ cwd, branch: 'codex/synthetic-agent-rehearsal', revision, bridge,
    model: async () => patch, saveProposal: async value => { saved = value; return writer.save(value); } });
  assert.equal(result.code, 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA');
  assert.equal(result.task_id, enqueued.id);
  assert.equal(saved.proposal.patch, patch);
  assert.equal(await readerClient.next(), enqueued.id);
  assert.equal((await readerClient.read(enqueued.id)).patch, patch);
  const rows = (await sql`SELECT status, result_summary, claim_token FROM fam_agent_tasks WHERE id=${enqueued.id};`)[0];
  assert.equal(rows[0].status, 'in_progress');
  assert.match(rows[0].result_summary, /Модель подготовила предложение/);
  const decisions = await archive.list('FAM_RU');
  assert.equal(decisions.ok, true);
  assert.ok(decisions.entries.length > 0);
  const review = { action: 'advance', task_id: enqueued.id, claim_token: rows[0].claim_token, stage: 'qa_failed', patch_sha256: saved.proposal.review.patch_sha256 };
  const denied = await bridge(review);
  assert.equal(denied.error, 'independent_review_required');
  const mismatched = await bridge({ ...review, patch_sha256: '0'.repeat(64) }, qaToken);
  assert.equal(mismatched.advanced, false);
  if (process.env.FAM_RU_QA_IMAGE_ID) {
    // Separate process receives only the QA credential, never the developer token.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME,
      CONTAINERS_CONF: process.env.CONTAINERS_CONF,
      FAM_RU_ARTIFACT_BROKER_URL: artifactUrl, FAM_RU_ARTIFACT_READER_TOKEN: artifactReaderToken,
      FAM_RU_AGENT_BRIDGE_URL: 'http://127.0.0.1:' + server.address().port + '/api/v1/internal/coder-task',
      FAM_RU_QA_WORKER_TOKEN: qaToken, FAM_RU_QA_IMAGE_ID: process.env.FAM_RU_QA_IMAGE_ID,
      FAM_RU_QA_CONNECTION: process.env.FAM_RU_QA_CONNECTION,
      FAM_RU_QA_ENGINE: process.env.FAM_RU_QA_ENGINE };
    const child = spawn(process.execPath, ['ru-migration/compat/run-ru-agent-qa.mjs', '--next'], { cwd, env });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const status = await new Promise((resolve, reject) => {
      child.on('error', reject); child.on('close', resolve);
    });
    assert.equal(status, 0, output);
    assert.match(output, /SANDBOX_REGRESSION_PASSED/);
    const events = (await sql`SELECT actor FROM fam_agent_task_events WHERE task_id=${enqueued.id};`)[0];
    assert.ok(events.some(e => e.actor === 'fam-ru-independent-qa-v1'));
    console.log('YDB_RU_AGENT_QA_PASS: separate QA process and offline container');
  } else {
    // Exercise rejection and transition without claiming sandbox execution.
    const reviewed = await bridge(review, qaToken);
    assert.equal(reviewed.advanced, true);
    assert.equal(await readerClient.acknowledge(enqueued.id, saved.proposal.review.patch_sha256), true);
    assert.equal(await readerClient.next(), null);
    const event = (await sql`SELECT actor FROM fam_agent_task_events WHERE task_id=${enqueued.id}
      AND event_type='blocked';`)[0];
    assert.deepEqual(event, [{ actor: 'fam-ru-independent-qa-v1' }]);
  }
  console.log('YDB_RU_AGENT_QUEUE_PASS: real queue, legal archive and HTTP bridge; synthetic model, no release');
} finally {
  if (artifactServer) await new Promise(resolve => artifactServer.close(resolve));
  if (artifactDir) rmSync(artifactDir, { recursive: true, force: true });
  if (server) await new Promise(resolve => server.close(resolve));
  await driver.close();
}
