import test from 'node:test';
import assert from 'node:assert/strict';
import { legacySchoolAgentReportDigest, mapLegacySchoolAgentReports } from './school-agent-report-migration.mjs';
import { createSchoolAgentReportYdbImporter } from './school-agent-report-ydb-import.mjs';

const metrics = () => ({
  listings: { active: 12, new_24h: 6 },
  safety: { unreviewed: 8, high_unreviewed: 6 },
  account_requests: { deletion_pending: 7, active_suspensions: 6 },
  ideas: { awaiting_council: 5 },
  agent_proposals: { pending: 6 },
});
const source = (school_id = 'synthetic-school-a', overrides = {}) => ({
  school_id, report_date: '2026-12-03', generated_at: '2026-12-03T15:00:00.654321+03:00', metrics: metrics(), ...overrides,
});
const ADMIN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMIN_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const review = row => ({ school_id: row.school_id, report_date: row.report_date,
  source_digest: legacySchoolAgentReportDigest(row), decision: 'retain', reviewed_by: row.school_id === 'synthetic-school-b' ? ADMIN_B : ADMIN_A, small_group_reviewed: true });

test('maps allowlisted aggregate fields, recreates summary and binds review to exact source row', () => {
  const row = source();
  const mapped = mapLegacySchoolAgentReports([row], [review(row)]);
  assert.equal(mapped.ok, true);
  assert.deepEqual(mapped.reports[0], {
    school_id: 'synthetic-school-a', report_date: '2026-12-03', generated_at: '2026-12-03T12:00:00.654321Z',
    summary: 'FAM — сводка за 03.12.2026: активных объявлений 12, новых за сутки 6; непроверенных сигналов безопасности 8, высокого уровня 6; запросов на удаление 7; идеи ожидают Совет 5; предложений аналитических правил ждут решения 6; активных временных ограничений 6.',
    metrics_json: JSON.stringify(metrics()), reviewed_by: ADMIN_A, source_digest: legacySchoolAgentReportDigest(row), small_group_reviewed: true,
  });
  assert.equal(mapped.live_import_authorized, false);
});

test('requires a row-bound small-group review for every retained row and excludes only by explicit decision', () => {
  const row = source(); const sparse = source('synthetic-school-b'); sparse.metrics.safety.unreviewed = 3; sparse.metrics.safety.high_unreviewed = 2;
  const sparseDecision = { ...review(sparse), small_group_reviewed: false };
  assert.equal(mapLegacySchoolAgentReports([sparse], [sparseDecision]).code, 'SCHOOL_AGENT_REPORT_SMALL_GROUP_REVIEW_REQUIRED');
  const reviewed = mapLegacySchoolAgentReports([sparse], [{ ...sparseDecision, small_group_reviewed: true }]);
  assert.equal(reviewed.ok, true);
  const excluded = mapLegacySchoolAgentReports([row], [{ ...review(row), decision: 'exclude' }]);
  assert.equal(excluded.ok, true); assert.equal(excluded.reports.length, 0); assert.equal(excluded.excluded, 1);
  assert.equal(mapLegacySchoolAgentReports([row], [{ ...review(row), source_digest: '0'.repeat(64) }]).code, 'SCHOOL_AGENT_REPORT_REVIEW_STALE');
});

test('rejects source summary, unknown metrics, duplicate keys and invalid values', () => {
  const row = source();
  assert.equal(legacySchoolAgentReportDigest({ ...row, summary: 'source text' }), null);
  assert.equal(mapLegacySchoolAgentReports([{ ...row, summary: 'source text' }], [review(row)]).code, 'INVALID_SCHOOL_AGENT_REPORT_ROW');
  assert.equal(mapLegacySchoolAgentReports([{ ...row, metrics: { ...metrics(), raw_content: 'private' } }], [review(row)]).code, 'INVALID_SCHOOL_AGENT_REPORT_ROW');
  assert.equal(mapLegacySchoolAgentReports([row, row], [review(row), review(row)]).code, 'DUPLICATE_SCHOOL_AGENT_REPORT');
  const invalid = source(); invalid.metrics.safety.high_unreviewed = 99;
  assert.equal(mapLegacySchoolAgentReports([invalid], [review(invalid)]).code, 'INVALID_SCHOOL_AGENT_REPORT_ROW');
  assert.equal(mapLegacySchoolAgentReports([row], []).code, 'INVALID_SCHOOL_AGENT_REPORT_INPUT');
});

function createFakeDb() {
  const schools = new Set(['synthetic-school-a', 'synthetic-school-b']);
  const profiles = new Map([
    [ADMIN_A, { school_id: 'synthetic-school-a', role: 'school_admin', active: true }],
    [ADMIN_B, { school_id: 'synthetic-school-b', role: 'school_admin', active: true }],
  ]);
  let reports = new Map();
  const execute = async (target, strings, values) => {
    const text = strings.join('?');
    if (text.includes('SELECT id FROM fam_schools')) return [[...(schools.has(values[0]) ? [{ id: values[0] }] : [])]];
    if (text.includes('FROM fam_user_profiles')) {
      const profile = profiles.get(values[0]);
      return [[...(profile?.school_id === values[1] && profile.role === 'school_admin' && profile.active ? [{ user_id: values[0] }] : [])]];
    }
    if (text.includes('SELECT report_date FROM fam_agent_school_daily_reports')) {
      const report = reports.get(`${values[0]}\0${values[1]}`);
      return [[...(report ? [{ report_date: report.report_date }] : [])]];
    }
    if (text.includes('SELECT generated_at = CAST')) {
      const report = reports.get(`${values[3]}\0${values[4]}`);
      return [[...(report ? [{ exact_timestamp: report.generated_at === values[0], exact_summary: report.summary === values[1], exact_metrics: report.metrics_json === values[2] }] : [])]];
    }
    if (text.includes('INSERT INTO fam_agent_school_daily_reports')) {
      const [school_id, report_date, generated_at, summary, metrics_json] = values;
      reports.set(`${school_id}\0${report_date}`, { school_id, report_date, generated_at, summary, metrics_json });
      return [[]];
    }
    throw new Error(`unexpected SQL: ${text}`);
  };
  const sql = (strings, ...values) => execute(reports, strings, values);
  sql.begin = async callback => {
    const before = new Map(reports);
    try { return await callback((strings, ...values) => execute(reports, strings, values)); }
    catch (error) { reports = before; throw error; }
  };
  return { sql, profiles, reports: () => reports };
}

test('YDB importer rechecks the review, school and active same-school reviewer; exact retry is safe', async () => {
  const db = createFakeDb(), importer = createSchoolAgentReportYdbImporter(db.sql), row = source(), mapped = mapLegacySchoolAgentReports([row], [review(row)]);
  assert.deepEqual(await importer.importBatch(mapped), { ok: true, code: 'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted: 1, unchanged: 0, excluded: 0, live_import_authorized: false });
  assert.deepEqual(await importer.importBatch(mapped), { ok: true, code: 'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted: 0, unchanged: 1, excluded: 0, live_import_authorized: false });
  const tampered = { ...mapped, reports: [{ ...mapped.reports[0], summary: 'сырой произвольный текст' }] };
  assert.equal((await importer.importBatch(tampered)).code, 'INVALID_SCHOOL_AGENT_REPORT_IMPORT_ROW');
  db.profiles.get(ADMIN_A).active = false;
  assert.equal((await importer.importBatch(mapLegacySchoolAgentReports([source('synthetic-school-a', { report_date: '2026-12-04' })], [
    (() => { const next = source('synthetic-school-a', { report_date: '2026-12-04' }); return review(next); })(),
  ]))).code, 'SCHOOL_AGENT_REPORT_REVIEWER_NOT_ACTIVE_SCHOOL_ADMIN');
  const excludedSource = source('synthetic-school-b');
  const excluded = mapLegacySchoolAgentReports([excludedSource], [{ ...review(excludedSource), decision: 'exclude' }]);
  assert.deepEqual(await importer.importBatch(excluded), {
    ok: true, code: 'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted: 0, unchanged: 0, excluded: 1, live_import_authorized: false,
  });
});

test('YDB importer rolls back earlier inserts when a later row conflicts', async () => {
  const db = createFakeDb(), importer = createSchoolAgentReportYdbImporter(db.sql);
  const first = source('synthetic-school-a'), second = source('synthetic-school-b');
  const mapped = mapLegacySchoolAgentReports([first, second], [review(first), review(second)]);
  assert.equal(mapped.ok, true);
  const changedSecond = source('synthetic-school-b'); changedSecond.metrics.listings.active++;
  // Seed the conflicting row through a separate valid import, then retry a batch
  // whose first report is new and whose second report differs.
  assert.equal((await importer.importBatch({ ...mapped, reports: [mapped.reports[1]], excluded: 0 })).ok, true);
  const changedMapped = mapLegacySchoolAgentReports([first, changedSecond], [review(first), review(changedSecond)]);
  const rollbackPlan = { ...changedMapped, reports: [changedMapped.reports[0], changedMapped.reports[1]], excluded: 0 };
  assert.equal((await importer.importBatch(rollbackPlan)).code, 'SCHOOL_AGENT_REPORT_TARGET_CONFLICT');
  assert.equal(db.reports().has(`synthetic-school-a\0${first.report_date}`), false);
});

test('school report chunks resume after interruption and verify the full plan before writing', async () => {
  const db=createFakeDb(), originalBegin=db.sql.begin;
  let calls=0;
  db.sql.begin=async callback=>{
    if(++calls===2)throw Error('synthetic interruption');
    return originalBegin(callback);
  };
  const sources=Array.from({length:501},(_,i)=>source('synthetic-school-a',{
    report_date:new Date(Date.UTC(2024,0,1+i)).toISOString().slice(0,10)
  }));
  const mapped=mapLegacySchoolAgentReports(sources,sources.map(review));
  const importer=createSchoolAgentReportYdbImporter(db.sql);
  const first=await importer.importBatch(mapped);
  assert.equal(first.ok,false);assert.equal(first.completed_reports,250);assert.equal(db.reports().size,250);
  const replay=await importer.importBatch(mapped);
  assert.equal(replay.ok,true);assert.equal(replay.unchanged,250);assert.equal(replay.inserted,251);
  assert.equal(db.reports().size,501);
  const invalid={...mapped,reports:[...mapped.reports,mapped.reports[0]]};
  const before=calls;
  assert.equal((await importer.importBatch(invalid)).ok,false);assert.equal(calls,before);
});
