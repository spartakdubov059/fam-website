import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareAgentEventArchive, createPostgresAgentEventArchiveReader, createYdbAgentEventArchiveWriter } from './legacy-agent-event-archive.mjs';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = Date.parse('2026-12-16T12:00:00Z');
const row = { source_id: '12', task_id: 'edededed-eded-4ded-8ded-edededed0001', event_type: 'completed',
  actor_code: 'system', source_digest: 'a'.repeat(64), created_at: '2026-12-15T10:00:00.123456Z' };
const snapshot = rows => ({ ok: true, rows, digest: hash(rows) });
const reader = rows => ({ readSnapshot: async () => snapshot(rows) });
const decisions = [{ source_id: row.source_id, source_digest: row.source_digest, decision: 'retain_minimized' }];
test('requires a decision for every exact source digest and keeps only minimized fields', async () => {
  const plan = await prepareAgentEventArchive({ reader: reader([row]), decisions, nowMs: now });
  assert.equal(plan.ok, true); assert.deepEqual(plan.rows, [row]); assert.equal(plan.live_import_authorized, false);
  assert.equal((await prepareAgentEventArchive({ reader: reader([row]), decisions: [], nowMs: now })).code, 'ARCHIVE_REVIEW_REQUIRED');
  assert.equal((await prepareAgentEventArchive({ reader: reader([row]), decisions: [{ ...decisions[0], source_digest: 'b'.repeat(64) }], nowMs: now })).code, 'ARCHIVE_REVIEW_REQUIRED');
  const excluded = await prepareAgentEventArchive({ reader: reader([row]), decisions: [{ ...decisions[0], decision: 'exclude' }], nowMs: now });
  assert.equal(excluded.excluded, 1); assert.deepEqual(excluded.rows, []);
});
test('rejects drift, expired retention and unexpected content', async () => {
  let calls = 0;
  assert.equal((await prepareAgentEventArchive({ reader: { readSnapshot: async () => snapshot([++calls === 1 ? row : { ...row, event_type: 'failed' }]) }, decisions, nowMs: now })).code, 'AGENT_EVENT_SOURCE_CHANGED');
  assert.equal((await prepareAgentEventArchive({ reader: reader([row]), decisions, nowMs: now + 181 * 86400000 })).code, 'ARCHIVE_RETENTION_REVIEW_REQUIRED');
  assert.equal((await prepareAgentEventArchive({ reader: reader([{ ...row, summary: 'private' }]), decisions, nowMs: now })).code, 'INVALID_ARCHIVE_ROW');
});
test('source uses a bounded read-only transaction and rolls back on invalid pages', async () => {
  const calls = [];
  const pool = { connect: async () => ({ query: async (sql, params) => { calls.push(sql); return params ? { rows: [row] } : {}; }, release() { calls.push('release'); } }) };
  assert.equal((await createPostgresAgentEventArchiveReader(pool).readSnapshot({ pageSize: 2 })).ok, true);
  assert.match(calls[0], /READ ONLY/); assert.equal(calls.at(-2), 'COMMIT'); assert.equal(calls.at(-1), 'release');
  const broken = { connect: async () => ({ query: async sql => { calls.push(sql); return { rows: [null] }; }, release() {} }) };
  assert.equal((await createPostgresAgentEventArchiveReader(broken).readSnapshot()).ok, false);
  assert.ok(calls.includes('ROLLBACK'));
});

test('archive writer snapshots reviewed rows before awaiting the transaction', async () => {
  const plan = structuredClone(await prepareAgentEventArchive({ reader: reader([row]), decisions, nowMs: now }));
  let inserted;
  const tx = async (strings, ...values) => {
    if (strings.join('').includes('INSERT INTO')) { inserted = values; return [[]]; }
    return [[]];
  };
  const sql = async () => [[]];
  sql.begin = async callback => {
    plan.rows[0].actor_code = 'developer';
    plan.rows[0].source_digest = 'b'.repeat(64);
    plan.excluded = 99;
    return callback(tx);
  };
  const result = await createYdbAgentEventArchiveWriter(sql, { now: () => now }).importBatch(plan);
  assert.equal(result.inserted, 1);
  assert.equal(result.excluded, 0);
  assert.equal(inserted[3], 'system');
  assert.equal(inserted[4], 'a'.repeat(64));
});

test('archive replay rejects incomplete target comparison evidence', async () => {
  const plan = await prepareAgentEventArchive({ reader: reader([row]), decisions, nowMs: now });
  const sql = async () => [[]];
  sql.begin = async callback => callback(async () => [[{}]]);
  const result = await createYdbAgentEventArchiveWriter(sql, { now: () => now }).importBatch(plan);
  assert.equal(result.code, 'AGENT_EVENT_ARCHIVE_CONFLICT_OR_WRITE_FAILED');
});
