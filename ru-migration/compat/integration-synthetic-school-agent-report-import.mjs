import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { legacySchoolAgentReportDigest, mapLegacySchoolAgentReports } from './school-agent-report-migration.mjs';
import { createSchoolAgentReportYdbImporter } from './school-agent-report-ydb-import.mjs';

const ADMIN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMIN_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const schools = ['synthetic-school-agent-import-a', 'synthetic-school-agent-import-b'];
const subjects = ['synthetic-school-agent-import-admin-a', 'synthetic-school-agent-import-admin-b'];
const dates = ['2099-12-27', '2099-12-28'];
const metrics = (delta = 0) => ({
  listings: { active: 12 + delta, new_24h: 6 },
  safety: { unreviewed: 8, high_unreviewed: 6 },
  account_requests: { deletion_pending: 7, active_suspensions: 6 },
  ideas: { awaiting_council: 5 },
  agent_proposals: { pending: 6 },
});
const source = (school_id, report_date, delta = 0) => ({ school_id, report_date,
  generated_at: '2099-12-27T15:00:00.654321+03:00', metrics: metrics(delta) });
const review = (row, reviewed_by) => ({ school_id: row.school_id, report_date: row.report_date,
  source_digest: legacySchoolAgentReportDigest(row), decision: 'retain', reviewed_by, small_group_reviewed: true });

async function run() {
  const driver = new Driver(`grpc://127.0.0.1:${process.env.FAM_RU_SYNTHETIC_YDB_PORT??2136}/local`, {'ydb.sdk.enable_discovery':false}); let ready = false, reserved = false;
  try {
    await driver.ready(); ready = true;
    const client = query(driver);
    const sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
    sql.begin = client.begin.bind(client);
    const collisions = (await sql`SELECT id FROM fam_schools WHERE id IN (${schools[0]}, ${schools[1]});`)[0];
    const profiles = (await sql`SELECT subject FROM fam_user_profiles WHERE subject IN (${subjects[0]}, ${subjects[1]});`)[0];
    const priorReports = (await sql`SELECT school_id FROM fam_agent_school_daily_reports
      WHERE (school_id = ${schools[0]} OR school_id = ${schools[1]})
        AND (report_date = ${dates[0]} OR report_date = ${dates[1]});`)[0];
    if (collisions.length || profiles.length || priorReports.length) throw new Error('synthetic school report fixture collision; refusing to alter existing rows');
    reserved = true;
    await sql`INSERT INTO fam_schools (id, name, city) VALUES (${schools[0]}, 'Синтетическая школа A', 'Тест');`;
    await sql`INSERT INTO fam_schools (id, name, city) VALUES (${schools[1]}, 'Синтетическая школа B', 'Тест');`;
    await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active)
      VALUES ('synthetic', ${subjects[0]}, ${ADMIN_A}, ${schools[0]}, 'school_admin', true);`;
    await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active)
      VALUES ('synthetic', ${subjects[1]}, ${ADMIN_B}, ${schools[1]}, 'school_admin', true);`;

    const first = source(schools[0], dates[0]), second = source(schools[1], dates[1]);
    const mapped = mapLegacySchoolAgentReports([first, second], [review(first, ADMIN_A), review(second, ADMIN_B)]);
    assert.equal(mapped.ok, true);
    const importer = createSchoolAgentReportYdbImporter(sql,{batchSize:1});
    assert.deepEqual(await importer.importBatch(mapped), {
      ok: true, code: 'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted: 2, unchanged: 0, excluded: 0, live_import_authorized: false,
    });
    assert.deepEqual(await importer.importBatch(mapped), {
      ok: true, code: 'SCHOOL_AGENT_REPORT_BATCH_IMPORTED', inserted: 0, unchanged: 2, excluded: 0, live_import_authorized: false,
    });

    const newBeforeConflict = source(schools[0], '2099-12-29');
    const changedSecond = source(schools[1], dates[1], 9);
    const changedBatch = mapLegacySchoolAgentReports([newBeforeConflict, changedSecond], [review(newBeforeConflict, ADMIN_A), review(changedSecond, ADMIN_B)]);
    assert.equal((await createSchoolAgentReportYdbImporter(sql).importBatch(changedBatch)).code, 'SCHOOL_AGENT_REPORT_TARGET_CONFLICT');
    const noPartial = (await sql`SELECT report_date FROM fam_agent_school_daily_reports
      WHERE school_id = ${schools[0]} AND report_date = '2099-12-29';`)[0];
    assert.equal(noPartial.length, 0, 'a report preceding the conflict must roll back');

    const smallGroup = source(schools[0], '2099-12-30'); smallGroup.metrics.safety.unreviewed = 3; smallGroup.metrics.safety.high_unreviewed = 2;
    assert.equal(mapLegacySchoolAgentReports([smallGroup], [{ ...review(smallGroup, ADMIN_A), small_group_reviewed: false }]).code,
      'SCHOOL_AGENT_REPORT_SMALL_GROUP_REVIEW_REQUIRED');
    const reviewedSmallGroup = mapLegacySchoolAgentReports([smallGroup], [{ ...review(smallGroup, ADMIN_A), small_group_reviewed: true }]);
    assert.equal((await importer.importBatch(reviewedSmallGroup)).inserted, 1);
    console.log('SYNTHETIC_SCHOOL_AGENT_REPORT_YDB_IMPORT_PASS');
  } finally {
    try {
      if (ready && reserved) {
        const client = query(driver);
        const sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
        for (const school of schools) await sql`DELETE FROM fam_agent_school_daily_reports WHERE school_id = ${school};`;
        for (const subject of subjects) await sql`DELETE FROM fam_user_profiles WHERE issuer = 'synthetic' AND subject = ${subject};`;
        for (const school of schools) await sql`DELETE FROM fam_schools WHERE id = ${school};`;
      }
    } finally { await driver.close(); }
  }
}

await run();
