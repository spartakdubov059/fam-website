import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresAgentDailyReportReader, exportAgentDailyReports } from './agent-daily-report-source-export.mjs';

const metrics = () => ({ listings: { active: 2, new_24h: 1 }, safety: { unreviewed: 2, high_unreviewed: 1 },
  account_requests: { deletion_pending: 0, active_suspensions: 0 }, ideas: { pending: 1, approved: 2, rejected: 0 },
  tasks: { queued: 1, completed_24h: 2, blocked_24h: 0, failed_24h: 0 } });
const rows = () => ['2026-12-01', '2026-12-02'].map(report_date => ({
  report_date, generated_at: '2026-12-02T00:00:00.123456Z', metrics: metrics(),
}));
test('exports bounded snapshots and rejects drift and unknown fields', async () => {
  const data = rows();
  const readPage = async ({ after, limit }) => data.filter(row => !after || row.report_date > after).slice(0, limit);
  const result = await exportAgentDailyReports({ readPage, pageSize: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.row_count, 2);
  assert.equal(result.mapping.reports[0].generated_at, '2026-12-02T00:00:00.123456Z');
  assert.equal(result.live_import_authorized, false);
  assert.equal((await exportAgentDailyReports({ readPage, maxRows: 1 })).ok, false);
  let calls = 0;
  assert.equal((await exportAgentDailyReports({ readPage: async () => {
    if (++calls === 2) data[0].metrics.listings.active++;
    return data;
  } })).code, 'REPORT_SOURCE_CHANGED');
  data[0].metrics.secret = 'unexpected';
  assert.equal((await exportAgentDailyReports({ readPage })).ok, false);
});
test('reader uses a read-only transaction and never selects summary', async () => {
  const queries = [];
  let released = false;
  const readPage = createPostgresAgentDailyReportReader({ connect: async () => ({
    query: async (sql, values) => { queries.push({ sql, values }); return { rows: [] }; },
    release: () => { released = true; },
  }) });
  await readPage({ after: '2026-12-01', limit: 5 });
  assert.match(queries[0].sql, /READ ONLY/);
  assert.doesNotMatch(queries[2].sql, /summary/i);
  assert.deepEqual(queries[2].values, ['2026-12-01', 5]);
  assert.equal(released, true);
});
