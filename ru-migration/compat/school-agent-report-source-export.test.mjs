import test from 'node:test';
import assert from 'node:assert/strict';
import { legacySchoolAgentReportDigest } from './school-agent-report-migration.mjs';
import { exportPrivateSchoolAgentReports } from './school-agent-report-source-export.mjs';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const metrics = n => ({
  listings: { active: 12 + n, new_24h: 6 },
  safety: { unreviewed: 8, high_unreviewed: 6 },
  account_requests: { deletion_pending: 7, active_suspensions: 6 },
  ideas: { awaiting_council: 5 },
  agent_proposals: { pending: 6 },
});
const rows = () => ['a', 'b', 'c'].map((suffix, index) => ({
  school_id: `synthetic-school-${suffix}`, report_date: '2026-12-03',
  generated_at: '2026-12-03T15:00:00.654321+03:00', metrics: metrics(index),
}));
const reviews = input => input.map(row => ({ school_id: row.school_id, report_date: row.report_date,
  source_digest: legacySchoolAgentReportDigest(row), decision: 'retain', reviewed_by: ADMIN, small_group_reviewed: true }));

function createReader(data, { onCall } = {}) {
  const calls = [];
  return {
    calls,
    async readSchoolAgentReportPage(request) {
      calls.push(request);
      onCall?.(calls.length, data);
      assert.deepEqual(request.columns, ['school_id', 'report_date', 'generated_at', 'metrics']);
      const sorted = [...data].sort((a, b) => a.school_id.localeCompare(b.school_id) || a.report_date.localeCompare(b.report_date));
      const matching = sorted.filter(row => request.after === null || row.school_id > request.after.school_id
        || (row.school_id === request.after.school_id && row.report_date > request.after.report_date));
      return { ok: true, rows: matching.slice(0, request.limit).map(row => structuredClone(row)) };
    },
  };
}

test('exports a bounded stable private snapshot using only minimized fields and explicit row reviews', async () => {
  const data = rows(), reader = createReader(data);
  const result = await exportPrivateSchoolAgentReports({ reader, reviewManifest: reviews(data), pageSize: 2, maxRows: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.source_table, 'private.fam_agent_school_daily_reports');
  assert.equal(result.row_count, 3);
  assert.equal(result.mapping.reports.length, 3);
  assert.equal(result.live_import_authorized, false);
  assert.equal(reader.calls.length, 4, 'two keyset pages must be read twice');
  assert.deepEqual(reader.calls[0].after, null);
  assert.deepEqual(reader.calls[1].after, { school_id: 'synthetic-school-b', report_date: '2026-12-03' });
});

test('fails closed when the private snapshot changes between keyset passes', async () => {
  const data = rows();
  const reader = createReader(data, { onCall(call, current) { if (call === 3) current[0].metrics.listings.active++; } });
  assert.equal((await exportPrivateSchoolAgentReports({ reader, reviewManifest: reviews(data), pageSize: 2 })).code,
    'SCHOOL_AGENT_REPORT_CHANGED_DURING_EXPORT');
});

test('rejects source rows with unreviewed columns, bad order, broken pages and stale reviews', async () => {
  const data = rows();
  const extra = createReader(data);
  const originalExtra = extra.readSchoolAgentReportPage.bind(extra);
  extra.readSchoolAgentReportPage = async request => {
    const result = await originalExtra(request);
    if (result.rows.length) result.rows[0].summary = 'не должно читаться';
    return result;
  };
  assert.equal((await exportPrivateSchoolAgentReports({ reader: extra, reviewManifest: reviews(data), pageSize: 2 })).code,
    'INVALID_SCHOOL_AGENT_REPORT_ROW');
  const reversed = createReader(data);
  reversed.readSchoolAgentReportPage = async () => ({ ok: true, rows: [data[1], data[0]] });
  assert.equal((await exportPrivateSchoolAgentReports({ reader: reversed, reviewManifest: reviews(data), pageSize: 10 })).code,
    'SCHOOL_AGENT_REPORT_SOURCE_PAGINATION_INVALID');
  const failing = { readSchoolAgentReportPage: async () => ({ ok: false }) };
  assert.equal((await exportPrivateSchoolAgentReports({ reader: failing, reviewManifest: [] })).code,
    'SCHOOL_AGENT_REPORT_SOURCE_READ_FAILED');
  assert.equal((await exportPrivateSchoolAgentReports({ reader: createReader(data), reviewManifest: [] })).code,
    'INVALID_SCHOOL_AGENT_REPORT_INPUT');
});

test('empty source table creates an explicit successful no-op mapping', async () => {
  const result = await exportPrivateSchoolAgentReports({ reader: createReader([]), reviewManifest: [] });
  assert.equal(result.ok, true);
  assert.equal(result.row_count, 0);
  assert.equal(result.mapping.reports.length, 0);
  assert.equal(result.mapping.excluded, 0);
});

test('review callback receives only the allowlisted snapshot and the source-bound digest', async () => {
  const data = rows(); let reviewed = null;
  const result = await exportPrivateSchoolAgentReports({ reader: createReader(data), reviewManifest: async candidates => {
    reviewed = candidates;
    return candidates.map(row => ({ school_id: row.school_id, report_date: row.report_date,
      source_digest: row.source_digest, decision: 'retain', reviewed_by: ADMIN, small_group_reviewed: true }));
  } });
  assert.equal(result.ok, true);
  assert.equal(reviewed.length, 3);
  assert.deepEqual(Object.keys(reviewed[0]).sort(), ['generated_at', 'metrics', 'report_date', 'school_id', 'source_digest'].sort());
});
