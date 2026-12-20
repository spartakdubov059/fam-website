import { mapLegacySchoolAgentReports } from './school-agent-report-migration.mjs';

const fail = code => ({ ok: false, code, live_import_authorized: false });
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const importCodeOf = error => {
  const seen = new Set(); let current = error;
  for (let depth = 0; depth < 8 && current && !seen.has(current); depth++, current = current.cause) {
    seen.add(current); if (typeof current.importCode === 'string') return current.importCode;
  }
  return null;
};

function prepare(mapped) {
  if (!exact(mapped, ['ok', 'code', 'reports', 'excluded', 'live_import_authorized'])
      || mapped.ok !== true || mapped.code !== 'SCHOOL_AGENT_REPORT_MAPPING_READY'
      || mapped.live_import_authorized !== false || !Array.isArray(mapped.reports)
      || !Number.isSafeInteger(mapped.excluded) || mapped.excluded < 0
      || mapped.reports.length + mapped.excluded > 10000) return fail('INVALID_SCHOOL_AGENT_REPORT_IMPORT_PLAN');
  const sources = [], reviews = [], seen = new Set();
  for (const report of mapped.reports) {
    if (!exact(report, ['school_id', 'report_date', 'generated_at', 'summary', 'metrics_json', 'reviewed_by', 'source_digest', 'small_group_reviewed'])
        || typeof report.school_id !== 'string' || report.school_id.length < 1 || report.school_id.length > 128
        || typeof report.report_date !== 'string' || typeof report.generated_at !== 'string'
        || typeof report.summary !== 'string' || report.summary.length < 1 || report.summary.length > 2000
        || typeof report.metrics_json !== 'string' || report.metrics_json.length > 4000
        || typeof report.reviewed_by !== 'string' || !UUID.test(report.reviewed_by)
        || !/^[a-f0-9]{64}$/.test(report.source_digest) || typeof report.small_group_reviewed !== 'boolean')
      return fail('INVALID_SCHOOL_AGENT_REPORT_IMPORT_ROW');
    let metrics;
    try { metrics = JSON.parse(report.metrics_json); } catch { return fail('INVALID_SCHOOL_AGENT_REPORT_IMPORT_ROW'); }
    if (JSON.stringify(metrics) !== report.metrics_json) return fail('INVALID_SCHOOL_AGENT_REPORT_IMPORT_ROW');
    const key = `${report.school_id}\u0000${report.report_date}`;
    if (seen.has(key)) return fail('DUPLICATE_SCHOOL_AGENT_REPORT_IMPORT_ROW');
    seen.add(key);
    const source = { school_id: report.school_id, report_date: report.report_date, generated_at: report.generated_at, metrics };
    sources.push(source);
    reviews.push({ school_id: report.school_id, report_date: report.report_date, source_digest: report.source_digest,
      decision: 'retain', reviewed_by: report.reviewed_by, small_group_reviewed: report.small_group_reviewed });
  }
  if (sources.length) {
    const rebuilt = mapLegacySchoolAgentReports(sources, reviews);
    if (!rebuilt.ok || rebuilt.reports.length !== mapped.reports.length) return fail('INVALID_SCHOOL_AGENT_REPORT_IMPORT_ROW');
    for (let index = 0; index < rebuilt.reports.length; index++) {
      const expected = rebuilt.reports[index], actual = mapped.reports[index];
      if (expected.school_id !== actual.school_id || expected.report_date !== actual.report_date
          || expected.generated_at !== actual.generated_at || expected.summary !== actual.summary
          || expected.metrics_json !== actual.metrics_json || expected.reviewed_by !== actual.reviewed_by
          || expected.source_digest !== actual.source_digest || expected.small_group_reviewed !== actual.small_group_reviewed)
        return fail('INVALID_SCHOOL_AGENT_REPORT_IMPORT_ROW');
    }
  }
  return { ok: true, reports: [...mapped.reports] };
}

// Transactional append-only import. Existing target rows are accepted only as
// exact retries; the importer never authorizes or reads live legacy data.
export function createSchoolAgentReportYdbImporter(sql, {batchSize = 250} = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function') throw new TypeError('transactional query client required');
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new RangeError('invalid school report batch size');
  const rows = result => {
    if (!Array.isArray(result) || !Array.isArray(result[0])) throw new Error('invalid query result');
    return result[0];
  };
  const abort = code => { const error = new Error(code); error.importCode = code; throw error; };
  const importChunk = async reports => {
    try {
      return await sql.begin(async tx => {
        let inserted = 0, unchanged = 0;
        for (const report of reports) {
          const school = rows(await tx`SELECT id FROM fam_schools WHERE id = ${report.school_id} LIMIT 2;`);
          if (school.length !== 1) abort(school.length ? 'SCHOOL_AGENT_REPORT_SCHOOL_DUPLICATE' : 'SCHOOL_AGENT_REPORT_SCHOOL_MISSING');
          const reviewer = rows(await tx`SELECT user_id FROM fam_user_profiles
            WHERE user_id = ${report.reviewed_by} AND school_id = ${report.school_id}
              AND role = 'school_admin' AND active = TRUE LIMIT 2;`);
          if (reviewer.length !== 1) abort('SCHOOL_AGENT_REPORT_REVIEWER_NOT_ACTIVE_SCHOOL_ADMIN');
          const existing = rows(await tx`SELECT report_date FROM fam_agent_school_daily_reports
            WHERE school_id = ${report.school_id} AND report_date = ${report.report_date} LIMIT 2;`);
          if (existing.length > 1) abort('SCHOOL_AGENT_REPORT_TARGET_DUPLICATE');
          if (existing.length === 1) {
            const exactRow = rows(await tx`SELECT generated_at = CAST(${report.generated_at} AS Timestamp) AS exact_timestamp,
                summary = ${report.summary} AS exact_summary, metrics_json = ${report.metrics_json} AS exact_metrics
              FROM fam_agent_school_daily_reports WHERE school_id = ${report.school_id}
                AND report_date = ${report.report_date} LIMIT 2;`);
            if (exactRow.length !== 1 || exactRow[0].exact_timestamp !== true || exactRow[0].exact_summary !== true
                || exactRow[0].exact_metrics !== true) abort('SCHOOL_AGENT_REPORT_TARGET_CONFLICT');
            unchanged++; continue;
          }
          await tx`INSERT INTO fam_agent_school_daily_reports
            (school_id, report_date, generated_at, summary, metrics_json)
            VALUES (${report.school_id}, ${report.report_date}, Unwrap(CAST(${report.generated_at} AS Timestamp)),
              ${report.summary}, ${report.metrics_json});`;
          const stored = rows(await tx`SELECT generated_at = CAST(${report.generated_at} AS Timestamp) AS exact_timestamp,
              summary = ${report.summary} AS exact_summary, metrics_json = ${report.metrics_json} AS exact_metrics
            FROM fam_agent_school_daily_reports WHERE school_id = ${report.school_id}
              AND report_date = ${report.report_date} LIMIT 2;`);
          if (stored.length !== 1 || stored[0].exact_timestamp !== true || stored[0].exact_summary !== true
              || stored[0].exact_metrics !== true) abort('SCHOOL_AGENT_REPORT_POSTCONDITION_FAILED');
          inserted++;
        }
        return { ok: true, code: 'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted, unchanged,
          live_import_authorized: false };
      });
    } catch (error) { return fail(importCodeOf(error) ?? 'SCHOOL_AGENT_REPORT_IMPORT_ROLLED_BACK'); }
  };
  return Object.freeze({async importBatch(mapped) {
    const plan = prepare(mapped);
    if (!plan.ok) return plan;
    let inserted = 0, unchanged = 0;
    for (let offset = 0; offset < plan.reports.length; offset += batchSize) {
      const result = await importChunk(plan.reports.slice(offset, offset + batchSize));
      if (!result.ok) return offset ? {...result, inserted, unchanged, completed_reports: offset} : result;
      inserted += result.inserted; unchanged += result.unchanged;
    }
    return {ok:true, code:'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted, unchanged,
      excluded:mapped.excluded, live_import_authorized:false};
  }});
}
