import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

// Disposable synthetic YDB only. Never accepts a remote endpoint.
const port = Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT ?? 2136);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid local port');
const driver = new Driver(`grpc://127.0.0.1:${port}/local`, { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-reviewer-deletion-' + randomUUID();
const issuer = 'https://synthetic.invalid/' + randomUUID();
const reviewer = randomUUID(), replacement = randomUUID(), applicant = randomUUID(), historical = randomUUID();
const request = randomUUID(), oldRequest = randomUUID();
let sql, connected = false;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
  sql.begin = client.begin.bind(client);
  const repo = createYdbListingsRepository(sql);
  await sql.begin(async tx => {
    for (const [id, role] of [[reviewer,'school_admin'],[replacement,'school_admin'],[applicant,'student'],[historical,'student']]) {
      await tx`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active)
        VALUES (${issuer}, ${id}, ${id}, ${school}, ${role}, true);`;
    }
    await tx`INSERT INTO fam_school_role_requests
      (issuer,subject,request_id,user_id,school_id,requested_role,status,review_started_by,review_started_at,created_at)
      VALUES (${issuer},${applicant},${request},${applicant},${school},'council_member','reviewing',${reviewer},CurrentUtcTimestamp(),CurrentUtcTimestamp());`;
    await tx`INSERT INTO fam_school_role_requests
      (issuer,subject,request_id,user_id,school_id,requested_role,status,review_started_by,review_started_at,reviewed_by,reviewed_at,created_at)
      VALUES (${issuer},${historical},${oldRequest},${historical},${school},'council_member','rejected',${reviewer},CurrentUtcTimestamp(),${reviewer},CurrentUtcTimestamp(),CurrentUtcTimestamp());`;
  });
  const job = await repo.beginAccountDeletion({ issuer, subject: reviewer, userId: reviewer });
  assert.equal(job.ok, true);
  assert.deepEqual(await repo.finishAccountDeletion({ issuer, subject: reviewer, userId: reviewer,
    schoolId: school, claimToken: job.claim_token }), { ok: true, deleted: true });
  const pending = (await sql`SELECT status,review_started_by,review_started_at FROM fam_school_role_requests
    WHERE issuer=${issuer} AND subject=${applicant};`)[0];
  assert.deepEqual(pending, [{ status: 'pending', review_started_by: null, review_started_at: null }]);
  const history = (await sql`SELECT status,review_started_by,reviewed_by,review_started_at IS NOT NULL AS had_start,
    reviewed_at IS NOT NULL AS had_review FROM fam_school_role_requests WHERE issuer=${issuer} AND subject=${historical};`)[0];
  assert.deepEqual(history, [{ status: 'rejected', review_started_by: null, reviewed_by: null, had_start: true, had_review: true }]);
  assert.equal(await repo.startSchoolRoleRequestReview(request, school, reviewer), false);
  assert.equal(await repo.startSchoolRoleRequestReview(request, school, replacement), true);
  assert.equal(await repo.reviewSchoolRoleRequest(request, school, replacement, 'approve'), true);
  assert.equal((await sql`SELECT role FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${applicant};`)[0][0].role, 'council_member');
  console.log('YDB_SYNTHETIC_REVIEWER_DELETION_PASS: pending request reassigned, completed history retained, deleted reviewer denied');
} finally {
  if (connected && sql) await sql.begin(async tx => {
    await tx`DELETE FROM fam_school_admin_audit WHERE school_id=${school};`;
    await tx`DELETE FROM fam_school_role_request_audit WHERE school_id=${school};`;
    await tx`DELETE FROM fam_school_role_requests WHERE issuer=${issuer};`;
    await tx`DELETE FROM fam_account_deletion_jobs WHERE user_id=${reviewer};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
