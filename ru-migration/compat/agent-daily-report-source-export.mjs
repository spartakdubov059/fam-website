import { createHash } from 'node:crypto';
import { mapLegacyAgentDailyReports } from './agent-daily-report-migration.mjs';

const fail = code => ({ ok: false, code, live_import_authorized: false });
const SQL = `SELECT report_date::text AS report_date,
  to_char(generated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS generated_at,
  metrics FROM private.fam_agent_daily_reports
  WHERE ($1::date IS NULL OR report_date > $1::date)
  ORDER BY report_date ASC LIMIT $2`;

// No summary, user identifiers or arbitrary text are selected. Unknown metric
// shapes are rejected by the mapper before any output is returned.
export function createPostgresAgentDailyReportReader(pool) {
  if (typeof pool?.connect !== 'function') throw new TypeError('read-only source pool required');
  return async function readPage({ after = null, limit = 250 } = {}) {
    if ((after !== null && (typeof after !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(after)))
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TypeError('invalid report page');
    let client, transaction = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); transaction = true;
      await client.query("SET LOCAL statement_timeout = '5s'");
      const result = await client.query(SQL, [after, limit]);
      if (!Array.isArray(result?.rows) || result.rows.length > limit) throw new Error('invalid_page');
      await client.query('COMMIT'); transaction = false;
      return result.rows;
    } finally {
      if (transaction) try { await client.query('ROLLBACK'); } catch { /* release below */ }
      client?.release?.();
    }
  };
}

export async function exportAgentDailyReports({ readPage, pageSize = 250, maxRows = 10000 } = {}) {
  if (typeof readPage !== 'function' || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
      || !Number.isSafeInteger(maxRows) || maxRows < 0 || maxRows > 10000) return fail('INVALID_REPORT_EXPORT_CONFIG');
  async function snapshot() {
    const reports = [];
    let after = null;
    for (;;) {
      let page;
      try { page = await readPage({ after, limit: pageSize }); } catch { return fail('REPORT_SOURCE_READ_FAILED'); }
      if (!Array.isArray(page) || page.length > pageSize || reports.length + page.length > maxRows)
        return fail('REPORT_SOURCE_PAGE_INVALID');
      if (!page.length) break;
      for (const row of page) {
        if (typeof row?.report_date !== 'string' || (after !== null && row.report_date <= after))
          return fail('REPORT_SOURCE_ORDER_INVALID');
        reports.push(row); after = row.report_date;
      }
      if (page.length < pageSize) break;
    }
    const mapping = mapLegacyAgentDailyReports(reports);
    if (!mapping.ok) return fail(mapping.code);
    const digest = createHash('sha256').update(JSON.stringify(['fam-ru-global-reports-v1', mapping.reports])).digest('hex');
    return { ok: true, mapping, digest, count: reports.length };
  }
  const first = await snapshot();
  if (!first.ok) return first;
  const second = await snapshot();
  if (!second.ok) return second;
  if (first.digest !== second.digest || first.count !== second.count) return fail('REPORT_SOURCE_CHANGED');
  return { ok: true, code: 'REPORT_SOURCE_EXPORTED', source_table: 'private.fam_agent_daily_reports',
    row_count: second.count, source_digest: second.digest, mapping: second.mapping,
    source_summary: 'excluded_and_regenerated', live_import_authorized: false };
}
