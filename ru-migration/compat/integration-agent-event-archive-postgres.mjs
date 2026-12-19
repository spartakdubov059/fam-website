import assert from 'node:assert/strict';
import pg from 'pg';
import { createPostgresAgentEventArchiveReader, prepareAgentEventArchive } from './legacy-agent-event-archive.mjs';
if (process.env.FAM_RU_SYNTHETIC_POSTGRES !== '1') throw new Error('Disposable PostgreSQL only');
const pool = new pg.Pool({ host: '127.0.0.1', port: 55432, database: 'synthetic_famru', user: 'postgres', password: 'synthetic-local-only' });
try {
  await pool.query(`CREATE SCHEMA private; CREATE TABLE private.fam_agent_task_events
    (id bigint PRIMARY KEY, task_id uuid NOT NULL, event_type text NOT NULL, actor text NOT NULL,
      summary text NOT NULL, metadata jsonb NOT NULL, created_at timestamptz NOT NULL);`);
  await pool.query(`INSERT INTO private.fam_agent_task_events VALUES
    (1,'edededed-eded-4ded-8ded-edededed0001','completed','system','synthetic private summary','{"secret":"synthetic"}', '2026-12-15 12:00:00.123456+00'),
    (2,'edededed-eded-4ded-8ded-edededed0002','failed','unknown private actor','synthetic other','{}','2026-12-15 13:00:00+00');`);
  const reader = createPostgresAgentEventArchiveReader(pool);
  const first = await reader.readSnapshot({ pageSize: 1 });
  assert.equal(first.ok, true); assert.equal(first.rows.length, 2);
  assert.equal(first.rows[1].actor_code, 'redacted');
  assert.equal(first.rows[0].created_at, '2026-12-15T12:00:00.123456Z');
  assert.ok(!JSON.stringify(first).includes('synthetic private summary'));
  assert.ok(!JSON.stringify(first).includes('unknown private actor'));
  const decisions = first.rows.map(row => ({ source_id: row.source_id, source_digest: row.source_digest, decision: 'retain_minimized' }));
  assert.equal((await prepareAgentEventArchive({ reader, decisions, nowMs: Date.parse('2026-12-16T00:00:00Z'), pageSize: 1 })).ok, true);
  await pool.query(`UPDATE private.fam_agent_task_events SET metadata = '{"changed":true}' WHERE id=1`);
  assert.equal((await prepareAgentEventArchive({ reader, decisions, nowMs: Date.parse('2026-12-16T00:00:00Z') })).code, 'ARCHIVE_REVIEW_REQUIRED');
  console.log('POSTGRES_AGENT_EVENT_ARCHIVE_PASS: bounded read, redaction, microseconds and changed metadata rejection');
} finally { await pool.end(); }
