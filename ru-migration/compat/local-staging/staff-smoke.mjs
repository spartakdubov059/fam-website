import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../../app/backend/repositories/ydb-listings.mjs';
import { origin, ydbPort, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
async function login(account) {
  const response = await fetch(origin + '/local-session', { method: 'POST', redirect: 'manual',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'account=' + account });
  assert.equal(response.status, 303);
  return response.headers.get('set-cookie').split(';')[0];
}
const call = (cookie, method = 'GET', source = origin) => fetch(origin + '/local-staff', {
  method, headers: { ...(cookie ? { cookie } : {}), ...(method === 'POST' ? { origin: source } : {}) },
});
assert.equal((await call()).status, 401);
assert.equal((await call(await login('student'), 'POST')).status, 403);
const admin = await login('admin');
assert.equal((await call(admin, 'POST', 'https://other.invalid')).status, 403);
const dashboard = await call(admin);
assert.equal(dashboard.status, 200);
const initial = await dashboard.text();
assert.ok(initial.includes('Рабочие показатели') && initial.includes('История проверки очереди'));
assert.ok(initial.includes('Проверок пока нет.'));
for (let i = 0; i < 2; i++) {
  const response = await call(admin, 'POST');
  assert.equal(response.status, 200, await response.text().then(text => text.includes('Проверка очереди завершена') ? '' : text));
}
const refreshed = await (await call(admin)).text();
assert.ok(refreshed.includes('created') && refreshed.includes('claimed') && refreshed.includes('completed'));
assert.ok(!refreshed.includes('payload_json') && !refreshed.includes('result_summary'));
// The local school report uses real scoped repositories and persists a review.
const formPost = (action, body = '') => fetch(origin + '/local-staff?action=' + action, {
  method: 'POST', headers: { cookie: admin, origin, 'content-type': 'application/x-www-form-urlencoded' }, body,
});
const report = await formPost('school-report');
assert.equal(report.status, 200);
const reportHtml = await report.text();
assert.ok(reportHtml.includes('Школьная сводка обновлена.'));
const proposal = /name="id" value="([a-f0-9]{64})"/.exec(reportHtml)?.[1];
assert.ok(proposal, 'empty synthetic school should produce a board review proposal');
const repeat = await formPost('school-report');
assert.equal(repeat.status, 200);
assert.ok((await repeat.text()).includes(proposal), 'refresh must reuse the same proposal');
// Even a caller bypassing the HTTP gate cannot review while suspended.
const guardDriver = new Driver(`grpc://127.0.0.1:${ydbPort}/local`, { 'ydb.sdk.enable_discovery': false });
try {
  await guardDriver.ready();
  const guardSql = query(guardDriver);
  const adminId = '33333333-3333-4333-8333-333333333333';
  const schoolId = 'synthetic-staging-school', suspensionId = 'synthetic-staff-review-guard';
  await guardSql`INSERT INTO fam_account_suspensions
    (school_id,target_id,suspension_id,target_role,duration_hours,reason,status,issued_by,created_at,expires_at)
    VALUES (${schoolId},${adminId},${suspensionId},'school_admin',Unwrap(CAST(1 AS Uint32)),
      'synthetic test','active','synthetic-reviewer',CurrentUtcTimestamp(),Unwrap(CurrentUtcTimestamp()+Interval('PT1H')));`;
  const repo = createYdbListingsRepository(guardSql);
  assert.equal(await repo.reviewSchoolAgentIdea({ id: proposal, schoolId, reviewerId: adminId, decision: 'approved' }), false);
  assert.equal((await formPost('review', new URLSearchParams({ id: proposal, decision: 'approve' }))).status, 403);
  await guardSql`UPDATE fam_account_suspensions SET status='lifted' WHERE target_id=${adminId} AND suspension_id=${suspensionId};`;
} finally { await guardDriver.close(); }
assert.equal((await formPost('review', new URLSearchParams({ id: proposal, decision: 'approve' }))).status, 200);
assert.equal((await formPost('review', new URLSearchParams({ id: proposal, decision: 'approve' }))).status, 409);
assert.equal((await formPost('review', 'id=bad&decision=approve')).status, 400);
const driver = new Driver(`grpc://127.0.0.1:${ydbPort}/local`, { 'ydb.sdk.enable_discovery': false });
try {
  await driver.ready();
  const sql = query(driver);
  const [tasks] = await sql`SELECT id,status FROM fam_agent_tasks WHERE task_type='queue_health_check';`;
  assert.equal(tasks.length, 1, 'repeated request must not duplicate the task');
  assert.equal(tasks[0].status, 'completed');
  const [events] = await sql`SELECT event_type FROM fam_agent_task_events WHERE task_id=${tasks[0].id};`;
  assert.deepEqual(events.map(x => x.event_type).sort(), ['claimed', 'completed', 'created']);
  console.log('LOCAL_STAFF_SMOKE_PASS: authorization, origin, real queue, audit and idempotent replay');
} finally { await driver.close(); }
