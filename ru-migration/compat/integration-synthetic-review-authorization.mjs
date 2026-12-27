import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

const port = Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT ?? 2136);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid local port');
const driver = new Driver(`grpc://127.0.0.1:${port}/local`, { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-review-auth-' + randomUUID(), issuer = 'https://synthetic.invalid/' + randomUUID();
const admin = randomUUID(), student = randomUUID(), foreign = randomUUID(), suspended = randomUUID();
const applicant = randomUUID(), request = randomUUID(), selfRequest = randomUUID(), suspensionId = randomUUID(), incident = randomUUID();
const fingerprint = 'a'.repeat(64);
let sql, connected = false;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const stmt = client(strings, ...values); stmt.on('error', () => {}); return stmt; };
  sql.begin = client.begin.bind(client);
  const repo = createYdbListingsRepository(sql);
  await sql.begin(async tx => {
    for (const [id, role, schoolId] of [[admin,'school_admin',school],[student,'student',school],
      [foreign,'school_admin',school+'-other'],[suspended,'school_admin',school]]) {
      await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
        VALUES (${issuer},${id},${id},${schoolId},${role},true);`;
    }
    for (const [subject, id] of [[applicant,request],[admin,selfRequest]]) {
      await tx`INSERT INTO fam_profile_requests
        (issuer,subject,request_id,school_id,first_name,last_name,class_name,person_type,staff_position,status,reviewed_by,created_at)
        VALUES (${issuer},${subject},${id},${school},'Тест','Пример','8А','student','','pending','',CurrentUtcTimestamp());`;
    }
    await tx`INSERT INTO fam_account_suspensions
      (school_id,target_id,suspension_id,target_role,duration_hours,reason,status,issued_by,created_at,expires_at)
      VALUES (${school},${suspended},${suspensionId},'school_admin',Unwrap(CAST(24 AS Uint32)),'synthetic','active',Unwrap(CAST(${admin} AS Utf8)),
      CurrentUtcTimestamp(),Unwrap(CurrentUtcTimestamp()+Interval('PT24H')));`;
    await tx`INSERT INTO fam_safety_incidents
      (school_id,pair_fingerprint,source_kind,category,incident_id,severity,created_at)
      VALUES (${school},${fingerprint},'message','targeted_harassment',${incident},'medium',CurrentUtcTimestamp());`;
  });
  const acknowledge = reviewerId => repo.acknowledgeSchoolSafetyReport({ schoolId: school, reviewerId, fingerprint,
    category: 'targeted_harassment', sourceKind: 'message' });
  for (const id of [student,foreign,suspended,randomUUID()]) {
    assert.equal(await repo.reviewSchoolProfileRequest(request, school, id, 'approve'), false);
    assert.equal(await acknowledge(id), false);
  }
  assert.equal(await repo.reviewSchoolProfileRequest(selfRequest, school, admin, 'reject'), false);
  assert.equal(await repo.reviewSchoolProfileRequest(request, school, admin, 'approve'), true);
  assert.equal(await acknowledge(admin), true);
  assert.equal((await sql`SELECT reviewed_by FROM fam_safety_incidents WHERE school_id=${school};`)[0][0].reviewed_by, admin);
  console.log('YDB_SYNTHETIC_REVIEW_AUTHORIZATION_PASS: active school admin only, suspended and foreign denied, self-review denied');
} finally {
  if (connected && sql) await sql.begin(async tx => {
    await tx`DELETE FROM fam_safety_incidents WHERE school_id=${school};`;
    await tx`DELETE FROM fam_account_suspensions WHERE target_id=${suspended} AND suspension_id=${suspensionId};`;
    await tx`DELETE FROM fam_profile_requests WHERE issuer=${issuer};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
