import { createHash } from 'node:crypto';
import { toYdbTimestamp } from './notification-read-ydb-import.mjs';

const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const metricShape = Object.freeze({
  listings: ['active', 'new_24h'],
  safety: ['unreviewed', 'high_unreviewed'],
  account_requests: ['deletion_pending', 'active_suspensions'],
  ideas: ['awaiting_council'],
  agent_proposals: ['pending'],
});

function safeMetrics(value) {
  if (!exact(value, Object.keys(metricShape))) return null;
  const result = {};
  for (const [section, keys] of Object.entries(metricShape)) {
    if (!exact(value[section], keys)) return null;
    result[section] = {};
    for (const key of keys) {
      const count = value[section][key];
      if (!Number.isSafeInteger(count) || count < 0 || count > 2_147_483_647) return null;
      result[section][key] = count;
    }
  }
  if (result.safety.high_unreviewed > result.safety.unreviewed) return null;
  return result;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function summary(date, metrics) {
  const formatted = `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;
  return `FAM — сводка за ${formatted}: активных объявлений ${metrics.listings.active}, новых за сутки ${metrics.listings.new_24h}; непроверенных сигналов безопасности ${metrics.safety.unreviewed}, высокого уровня ${metrics.safety.high_unreviewed}; запросов на удаление ${metrics.account_requests.deletion_pending}; идеи ожидают Совет ${metrics.ideas.awaiting_council}; предложений аналитических правил ждут решения ${metrics.agent_proposals.pending}; активных временных ограничений ${metrics.account_requests.active_suspensions}.`;
}

export function legacySchoolAgentReportDigest(row) {
  if (!exact(row, ['school_id', 'report_date', 'generated_at', 'metrics'])
      || typeof row.school_id !== 'string' || !row.school_id.trim() || !validDate(row.report_date)) return null;
  let timestamp;
  try { timestamp = toYdbTimestamp(row.generated_at); } catch { return null; }
  const metrics = safeMetrics(row.metrics);
  if (!metrics) return null;
  return createHash('sha256').update(JSON.stringify({ school_id: row.school_id, report_date: row.report_date,
    generated_at: timestamp, metrics })).digest('hex');
}

// Every source report needs a row-bound retention decision and explicit
// small-group review; no numerical disclosure threshold is invented here.
// This is an import gate, not legal approval or authorization for live data.
export function mapLegacySchoolAgentReports(sourceRows, reviewManifest) {
  if (!Array.isArray(sourceRows) || sourceRows.length > 10000
      || !Array.isArray(reviewManifest) || reviewManifest.length !== sourceRows.length) {
    return fail('INVALID_SCHOOL_AGENT_REPORT_INPUT');
  }
  const rows = new Map();
  for (let index = 0; index < sourceRows.length; index++) {
    const source = sourceRows[index];
    if (!exact(source, ['school_id', 'report_date', 'generated_at', 'metrics'])
        || typeof source.school_id !== 'string' || !source.school_id.trim() || source.school_id.length > 128
        || !validDate(source.report_date)) return Object.freeze({ ...fail('INVALID_SCHOOL_AGENT_REPORT_ROW'), row_index: index });
    const generatedAt = (() => { try { return toYdbTimestamp(source.generated_at); } catch { return null; } })();
    const metrics = safeMetrics(source.metrics);
    if (!generatedAt || !metrics) return Object.freeze({ ...fail('INVALID_SCHOOL_AGENT_REPORT_ROW'), row_index: index });
    const key = `${source.school_id}\u0000${source.report_date}`;
    if (rows.has(key)) return Object.freeze({ ...fail('DUPLICATE_SCHOOL_AGENT_REPORT'), row_index: index });
    rows.set(key, { source, generatedAt, metrics, digest: legacySchoolAgentReportDigest(source) });
  }

  const decisions = new Map();
  for (const decision of reviewManifest) {
    if (!exact(decision, ['school_id', 'report_date', 'source_digest', 'decision', 'reviewed_by', 'small_group_reviewed'])
        || typeof decision.school_id !== 'string' || !validDate(decision.report_date)
        || !/^[a-f0-9]{64}$/.test(decision.source_digest) || !['retain', 'exclude'].includes(decision.decision)
        || typeof decision.reviewed_by !== 'string' || !UUID.test(decision.reviewed_by)
        || typeof decision.small_group_reviewed !== 'boolean') return fail('INVALID_SCHOOL_AGENT_REPORT_REVIEW');
    const key = `${decision.school_id}\u0000${decision.report_date}`;
    if (decisions.has(key)) return fail('DUPLICATE_SCHOOL_AGENT_REPORT_REVIEW');
    decisions.set(key, decision);
  }

  const reports = [];
  for (const [key, item] of rows) {
    const decision = decisions.get(key);
    if (!decision || decision.source_digest !== item.digest) return fail('SCHOOL_AGENT_REPORT_REVIEW_STALE');
    if (decision.decision === 'exclude') continue;
    if (decision.small_group_reviewed !== true)
      return fail('SCHOOL_AGENT_REPORT_SMALL_GROUP_REVIEW_REQUIRED');
    reports.push(Object.freeze({ school_id: item.source.school_id, report_date: item.source.report_date,
      generated_at: item.generatedAt, summary: summary(item.source.report_date, item.metrics),
      metrics_json: JSON.stringify(item.metrics), reviewed_by: decision.reviewed_by,
      source_digest: item.digest, small_group_reviewed: decision.small_group_reviewed }));
  }
  reports.sort((a, b) => a.school_id.localeCompare(b.school_id) || a.report_date.localeCompare(b.report_date));
  return Object.freeze({ ok: true, code: 'SCHOOL_AGENT_REPORT_MAPPING_READY', reports: Object.freeze(reports),
    excluded: sourceRows.length - reports.length, live_import_authorized: false });
}
