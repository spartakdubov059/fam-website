import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { prepareAgentEventArchive, createYdbAgentEventArchiveWriter } from './legacy-agent-event-archive.mjs';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const source = [{ source_id: '123', task_id: 'edededed-eded-4ded-8ded-edededed0001', event_type: 'completed',
  actor_code: 'system', source_digest: 'a'.repeat(64), created_at: '2026-12-15T12:00:00.123456Z' }];
const now = Date.parse('2026-12-16T00:00:00Z');
const plan = await prepareAgentEventArchive({ reader: { readSnapshot: async () => ({ ok: true, rows: source, digest: hash(source) }) },
  decisions: [{ source_id: '123', source_digest: 'a'.repeat(64), decision: 'retain_minimized' }], nowMs: now });
assert.equal(plan.ok, true);
const driver = new Driver('grpc://127.0.0.1:2136/local');
try {
  await driver.ready(); const sql = query(driver), writer = createYdbAgentEventArchiveWriter(sql, { now: () => now });
  const complete = createYdbAgentEventArchiveWriter(sql, { now: () => now, requireCompleteTarget: true });
  assert.equal((await complete.importBatch(plan)).inserted, 1);
  assert.equal((await writer.importBatch(plan)).unchanged, 1);
  const changed = [{ ...source[0], source_digest: 'b'.repeat(64) }];
  const conflict = { ...plan, rows: changed, archive_digest: hash(changed) };
  assert.equal((await writer.importBatch(conflict)).code, 'AGENT_EVENT_ARCHIVE_CONFLICT_OR_WRITE_FAILED');
  const found = (await sql`SELECT source_digest, created_at = CAST('2026-12-15T12:00:00.123456Z' AS Timestamp) AS exact_time
    FROM fam_legacy_agent_event_archive WHERE source_id = '123';`)[0];
  assert.equal(found.length, 1); assert.equal(found[0].source_digest, 'a'.repeat(64)); assert.equal(found[0].exact_time, true);
  assert.equal((await complete.importBatch(plan)).unchanged, 1);
  const extra = [{ ...source[0], source_id: '456' }];
  assert.equal((await writer.importBatch({ ...plan, rows: extra, archive_digest: hash(extra) })).inserted, 1);
  assert.equal((await complete.importBatch(plan)).ok, false, 'unexpected target rows must block full recovery');
  assert.equal((await sql`SELECT source_id FROM fam_legacy_agent_event_archive WHERE source_id = '456';`)[0].length, 1,
    'unexpected data must not be deleted');
  assert.equal((await sql`SELECT id FROM fam_agent_tasks WHERE id = 'edededed-eded-4ded-8ded-edededed0001';`)[0].length, 0);
  console.log('YDB_AGENT_EVENT_ARCHIVE_PASS: minimized archive, exact replay, conflict refusal, no task activation');
} finally { await driver.close(); }
