import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { formatMessageCursor } from '../app/backend/services/message-page-cursor.mjs';

const port = Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT ?? 2136);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid local port');
const driver = new Driver(`grpc://127.0.0.1:${port}/local`, { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-profile-pages-' + randomUUID(), issuer = 'https://synthetic.invalid/' + randomUUID();
const fixtures = Array.from({ length: 53 }, () => ({ user: randomUUID(), request: randomUUID() }));
let sql, connected = false;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const stmt = client(strings, ...values); stmt.on('error', () => {}); return stmt; };
  sql.begin = client.begin.bind(client);
  const repo = createYdbListingsRepository(sql);
  await sql.begin(async tx => {
    for (const [i, row] of fixtures.entries()) {
      const schoolId = i === 52 ? school + '-other' : school;
      await tx`INSERT INTO fam_profile_requests
        (issuer,subject,request_id,school_id,first_name,last_name,class_name,person_type,staff_position,status,reviewed_by,created_at)
        VALUES (${issuer},${row.user},${row.request},${schoolId},'Тест','Пример','8А','student','','pending','',
          Unwrap(CAST('2099-01-01T10:00:00.123456Z' AS Timestamp))); `;
      await tx`INSERT INTO fam_user_profiles
        (issuer,subject,user_id,school_id,role,active,person_type,staff_position,staff_verification_status)
        VALUES (${issuer},${row.user},${row.user},${schoolId},'student',true,'school_staff','Учитель','pending');`;
    }
  });
  const first = await repo.listPendingSchoolProfileRequests(school);
  assert.equal(first.length, 51);
  const second = await repo.listPendingSchoolProfileRequests(school, formatMessageCursor(first[49].cursor_micros, first[49].request_id));
  assert.deepEqual([...first.slice(0, 50), ...second].map(row => row.request_id), fixtures.slice(0, 52).map(row => row.request).sort());
  const staffFirst = await repo.listPendingSchoolStaffVerifications(school);
  assert.equal(staffFirst.length, 51);
  const staffSecond = await repo.listPendingSchoolStaffVerifications(school, staffFirst[49].user_id);
  assert.deepEqual([...staffFirst.slice(0, 50), ...staffSecond].map(row => row.user_id), fixtures.slice(0, 52).map(row => row.user).sort());
  console.log('YDB_SYNTHETIC_PROFILE_REVIEW_PAGES_PASS: 52 profiles and staff, no gaps, duplicates or foreign school rows');
} finally {
  if (connected && sql) await sql.begin(async tx => {
    await tx`DELETE FROM fam_profile_requests WHERE issuer=${issuer};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
