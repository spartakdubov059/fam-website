import { createHash } from 'node:crypto';
import { legacySchoolAgentReportDigest, mapLegacySchoolAgentReports } from './school-agent-report-migration.mjs';

const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const SOURCE_COLUMNS = Object.freeze(['school_id', 'report_date', 'generated_at', 'metrics']);
const compare = (left, right) => left.school_id.localeCompare(right.school_id)
  || left.report_date.localeCompare(right.report_date);

function digestRows(rows) {
  const rowDigests = rows.map(legacySchoolAgentReportDigest);
  if (rowDigests.some(digest => digest === null)) return null;
  return createHash('sha256').update(JSON.stringify(['fam-ru-school-agent-reports-v1', rowDigests])).digest('hex');
}

async function readOnce(reader, { pageSize, maxRows }) {
  const rows = [];
  let after = null;
  for (;;) {
    let page;
    try { page = await reader.readSchoolAgentReportPage({ columns: SOURCE_COLUMNS, after, limit: pageSize }); }
    catch { return fail('SCHOOL_AGENT_REPORT_SOURCE_READ_FAILED'); }
    if (!page || page.ok !== true || !Array.isArray(page.rows)) return fail('SCHOOL_AGENT_REPORT_SOURCE_READ_FAILED');
    if (page.rows.length > pageSize || rows.length + page.rows.length > maxRows) return fail('SCHOOL_AGENT_REPORT_SOURCE_TOO_LARGE');
    if (!page.rows.length) break;
    for (const row of page.rows) {
      if (!row || typeof row.school_id !== 'string' || typeof row.report_date !== 'string'
          || (rows.length && compare(rows.at(-1), row) >= 0)) return fail('SCHOOL_AGENT_REPORT_SOURCE_PAGINATION_INVALID');
      rows.push(row);
    }
    const last = page.rows.at(-1);
    after = { school_id: last.school_id, report_date: last.report_date };
    if (page.rows.length < pageSize) break;
  }
  const digest = digestRows(rows);
  if (digest === null) return fail('INVALID_SCHOOL_AGENT_REPORT_ROW');
  return { ok: true, rows, digest };
}

// The private schema must be read through an operator-controlled, read-only SQL
// connection. No REST schema exposure or source credentials are configured here.
// A caller supplies only this narrow keyset-page reader; each bounded snapshot is
// read twice and compared before the reviewed target mapping is returned.
export async function exportPrivateSchoolAgentReports({ reader, reviewManifest, pageSize = 250, maxRows = 10000 } = {}) {
  if (typeof reader?.readSchoolAgentReportPage !== 'function'
      || !(Array.isArray(reviewManifest) || typeof reviewManifest === 'function')
      || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
      || !Number.isSafeInteger(maxRows) || maxRows < 0 || maxRows > 10000) {
    return fail('INVALID_SCHOOL_AGENT_REPORT_EXPORT_CONFIG');
  }
  const first = await readOnce(reader, { pageSize, maxRows });
  if (!first.ok) return first;
  const second = await readOnce(reader, { pageSize, maxRows });
  if (!second.ok) return second;
  if (first.digest !== second.digest || first.rows.length !== second.rows.length) return fail('SCHOOL_AGENT_REPORT_CHANGED_DURING_EXPORT');
  let decisions = reviewManifest;
  if (typeof reviewManifest === 'function') {
    const candidates = second.rows.map(row => Object.freeze({ ...row, source_digest: legacySchoolAgentReportDigest(row) }));
    try { decisions = await reviewManifest(Object.freeze(candidates)); }
    catch { return fail('SCHOOL_AGENT_REPORT_REVIEW_FAILED'); }
    if (!Array.isArray(decisions)) return fail('INVALID_SCHOOL_AGENT_REPORT_REVIEW');
  }
  const mapping = mapLegacySchoolAgentReports(second.rows, decisions);
  if (!mapping.ok) return fail(mapping.code);
  return Object.freeze({ ok: true, code: 'SCHOOL_AGENT_REPORT_SOURCE_EXPORTED',
    source_table: 'private.fam_agent_school_daily_reports', row_count: second.rows.length,
    source_digest: second.digest, mapping, live_import_authorized: false });
}
