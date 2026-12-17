import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbAgentTaskQueue } from '../app/backend/repositories/ydb-agent-task-queue.mjs';
import { createCoderTaskBridge } from '../app/backend/services/coder-task-bridge.mjs';
import { createYdbLegalDecisionArchive } from '../app/backend/services/fam-legal-decision-archive.mjs';
import { runRuAgentQueueTask } from './ru-agent-queue-runner.mjs';

if (process.env.FAM_RU_SYNTHETIC_AGENT_QUEUE !== '1') throw Error('disposable_synthetic_database_required');
const driver = new Driver('grpc://127.0.0.1:2136/local', { 'ydb.sdk.enable_discovery': false });
let server;
try {
  await driver.ready();
  const sql = query(driver);
  const queue = createYdbAgentTaskQueue(sql);
  const archive = createYdbLegalDecisionArchive(sql);
  const clock = (await sql`SELECT CurrentUtcTimestamp() AS now;`)[0][0].now;
  const time = new Date(clock);
  const slot = new Date(time); slot.setUTCMinutes(Math.floor(slot.getUTCMinutes() / 15) * 15, 0, 0);
  await sql`INSERT INTO fam_site_error_counts (hour_bucket, event_code, page_area, event_count, created_at, updated_at)
    VALUES (CurrentUtcTimestamp(), 'js_runtime', 'other', Unwrap(CAST(3 AS Uint32)), CurrentUtcTimestamp(), CurrentUtcTimestamp());`;
  const enqueued = await queue.enqueueSafeCoderTask(slot.toISOString().slice(0, 16));
  assert.equal(enqueued.created, true);
  const token = randomBytes(32).toString('hex');
  const handler = createCoderTaskBridge({ queue, token, legalDecisionArchive: archive });
  server = createServer(async (req, res) => {
    const result = await handler(req);
    res.writeHead(result.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result.body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const bridge = async body => {
    const response = await fetch('http://127.0.0.1:' + server.address().port, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-fam-agent-token': token }, body: JSON.stringify(body) });
    return response.json();
  };
  const cwd = process.cwd();
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const path = 'ru-migration/app/web/hero-carousel.js';
  const patch = 'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path
    + '\n@@ -1,1 +1,2 @@\n+// Synthetic queue rehearsal\n function node(document, label, index) {\n';
  let saved;
  const result = await runRuAgentQueueTask({ cwd, branch: 'codex/synthetic-agent-rehearsal', revision, bridge,
    model: async () => patch, saveProposal: async value => { saved = value; return true; } });
  assert.equal(result.code, 'AGENT_PROPOSAL_AWAITING_INDEPENDENT_QA');
  assert.equal(result.task_id, enqueued.id);
  assert.equal(saved.proposal.patch, patch);
  const rows = (await sql`SELECT status, result_summary, claim_token FROM fam_agent_tasks WHERE id=${enqueued.id};`)[0];
  assert.equal(rows[0].status, 'in_progress');
  assert.match(rows[0].result_summary, /Модель подготовила предложение/);
  const decisions = await archive.list('FAM_RU');
  assert.equal(decisions.ok, true);
  assert.ok(decisions.entries.length > 0);
  const finished = await bridge({ action: 'finish', task_id: enqueued.id,
    claim_token: rows[0].claim_token, result_code: 'model_blocked' });
  assert.equal(finished.saved, true);
  console.log('YDB_RU_AGENT_QUEUE_PASS: real queue, legal archive and HTTP bridge; synthetic model, no release');
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await driver.close();
}
