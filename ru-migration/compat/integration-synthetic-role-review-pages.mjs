import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { formatMessageCursor } from '../app/backend/services/message-page-cursor.mjs';

const port = Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT ?? 2136);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid local port');
const driver = new Driver(`grpc://127.0.0.1:${port}/local`, { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-role-pages-' + randomUUID(), issuer = 'https://synthetic.invalid/' + randomUUID();
const fixtures = Array.from({ length: 56 }, () => ({ user: randomUUID(), request: randomUUID() }));
let sql, connected = false;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const stmt = client(strings, ...values); stmt.on('error', () => {}); return stmt; };
  sql.begin = client.begin.bind(client);
  const repo = createYdbListingsRepository(sql);
  await sql.begin(async tx => {
    for (const [i, row] of fixtures.entries()) {
      const schoolId = i === 55 ? school + '-other' : school;
      await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
        VALUES (${issuer},${row.user},${row.user},${schoolId},'student',true);`;
      await tx`INSERT INTO fam_school_role_requests
        (issuer,subject,request_id,user_id,school_id,requested_role,status,created_at)
        VALUES (${issuer},${row.user},${row.request},${row.user},${schoolId},'council_member',
          ${i === 54 ? 'rejected' : 'pending'},Unwrap(CAST('2026-11-20T10:00:00.123456Z' AS Timestamp))); `;
    }
  });
  const first = await repo.listPendingSchoolRoleRequests(school);
  assert.equal(first.length, 51);
  const cursor = formatMessageCursor(first[49].cursor_micros, first[49].request_id);
  const second = await repo.listPendingSchoolRoleRequests(school, cursor);
  assert.equal(second.length, 4);
  const actual = [...first.slice(0, 50), ...second].map(row => row.request_id);
  assert.deepEqual(actual, fixtures.slice(0,54).map(row => row.request).sort());
  assert.equal(new Set(actual).size, 54);
  console.log('YDB_SYNTHETIC_ROLE_REVIEW_PAGES_PASS: 54 tied requests, no gaps or duplicates, foreign and closed excluded');
} finally {
  if (connected && sql) await sql.begin(async tx => {
    await tx`DELETE FROM fam_school_role_requests WHERE issuer=${issuer};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
