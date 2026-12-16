import assert from 'node:assert/strict';
import pg from 'pg';
import { createPostgresAgentDailyReportReader, exportAgentDailyReports } from './agent-daily-report-source-export.mjs';

if (process.env.FAM_RU_SYNTHETIC_POSTGRES !== '1') throw new Error('Disposable PostgreSQL only');
const config = { host: '127.0.0.1', port: 55432, database: 'synthetic_famru' };
const admin = new pg.Pool({ ...config, user: 'postgres', password: 'synthetic-local-only' });
let readerPool;
try {
  await admin.query(`CREATE TABLE private.fam_agent_daily_reports (
    report_date date PRIMARY KEY, generated_at timestamptz NOT NULL, summary text NOT NULL, metrics jsonb NOT NULL);
    CREATE ROLE synthetic_report_reader LOGIN PASSWORD 'synthetic-report-only';
    GRANT USAGE ON SCHEMA private TO synthetic_report_reader;
    GRANT SELECT (report_date, generated_at, metrics) ON private.fam_agent_daily_reports TO synthetic_report_reader;`);
  const metrics = { listings: { active: 2, new_24h: 1 }, safety: { unreviewed: 2, high_unreviewed: 1 },
    account_requests: { deletion_pending: 0, active_suspensions: 0 }, ideas: { pending: 1, approved: 2, rejected: 0 },
    tasks: { queued: 1, completed_24h: 2, blocked_24h: 0, failed_24h: 0 } };
  await admin.query(`INSERT INTO private.fam_agent_daily_reports VALUES
    ('2026-12-01', '2026-12-01 12:00:00.123456+00', 'private synthetic summary', $1),
    ('2026-12-02', '2026-12-02 12:00:00+00', 'private synthetic summary', $1)`, [JSON.stringify(metrics)]);
  readerPool = new pg.Pool({ ...config, user: 'synthetic_report_reader', password: 'synthetic-report-only' });
  await assert.rejects(readerPool.query('SELECT summary FROM private.fam_agent_daily_reports'));
  await assert.rejects(readerPool.query('UPDATE private.fam_agent_daily_reports SET summary = \'x\''));
  const readPage = createPostgresAgentDailyReportReader(readerPool);
  const result = await exportAgentDailyReports({ readPage, pageSize: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.row_count, 2);
  assert.equal(result.mapping.reports[0].generated_at, '2026-12-01T12:00:00.123456Z');
  assert.ok(!JSON.stringify(result).includes('private synthetic summary'));
  await admin.query(`UPDATE private.fam_agent_daily_reports SET metrics = metrics || '{"unexpected":true}'::jsonb
    WHERE report_date = '2026-12-01'`);
  assert.equal((await exportAgentDailyReports({ readPage })).ok, false);
  console.log('POSTGRES_GLOBAL_REPORT_EXPORT_PASS');
} finally { await readerPool?.end(); await admin.end(); }
