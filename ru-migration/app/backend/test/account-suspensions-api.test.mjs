import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createListingsApi } from '../services/listings-api.mjs';

const targetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const admin = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', school_id: 'school-a', role: 'school_admin' };
function request(method, url, body = null) {
  const req = body === null ? Readable.from([]) : Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = method; req.url = url; req.headers = {};
  return req;
}
function api({ authenticatedAt = Math.floor(Date.now() / 1000), stepUpConfirmedAt = null, role = 'school_admin', repository = {} } = {}) {
  return createListingsApi({
    authenticate: async () => ({ issuer: 'https://issuer.test', subject: 'admin', authenticated_at: authenticatedAt, step_up_confirmed_at: stepUpConfirmedAt }),
    resolveActor: async () => role ? ({ ...admin, role }) : null,
    repository: { getActiveAccountSuspension: async () => null, ...repository },
  });
}

test('suspension issue and lift require fresh authentication and delegate only school-scoped inputs', async () => {
  const calls = [];
  const handler = api({ repository: {
    issueAccountSuspension: async input => { calls.push(['issue', input]); return { ok: true, suspension: { suspension_id: 'synthetic-id', duration_hours: input.durationHours } }; },
    liftAccountSuspension: async input => { calls.push(['lift', input]); return true; },
  } });
  const issued = await handler(request('PATCH', `/api/v1/suspensions/${targetId}`, {
    action: 'issue', duration_hours: 72, reason: 'Repeatedly disrupted the shared school board.',
  }));
  assert.equal(issued.status, 201);
  assert.deepEqual(calls[0], ['issue', { schoolId: 'school-a', targetId, actorId: admin.id, durationHours: 72, reason: 'Repeatedly disrupted the shared school board.' }]);
  const lifted = await handler(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'lift' }));
  assert.deepEqual(lifted, { status: 200, body: { ok: true, status: 'lifted' } });
  assert.deepEqual(calls[1], ['lift', { schoolId: 'school-a', targetId, actorId: admin.id }]);
});

test('a suspended administrator cannot issue or lift another account suspension', async () => {
  let mutations = 0;
  const handler = api({ repository: {
    getActiveAccountSuspension: async (schoolId, userId) => {
      assert.equal(schoolId, admin.school_id);
      assert.equal(userId, admin.id);
      return { reason: 'synthetic restriction', expires_at: '2099-01-01T00:00:00Z' };
    },
    issueAccountSuspension: async () => { mutations++; return { ok: true }; },
    liftAccountSuspension: async () => { mutations++; return true; },
  } });
  const issue = await handler(request('PATCH', `/api/v1/suspensions/${targetId}`, {
    action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the school group.',
  }));
  const lift = await handler(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'lift' }));
  assert.deepEqual(issue, { status: 403, body: { ok: false, error: 'account_suspended' } });
  assert.deepEqual(lift, issue);
  assert.equal(mutations, 0);
});

test('a suspended administrator cannot read school administration data or revoke roles', async () => {
  let reads = 0; let mutations = 0;
  const handler = api({ repository: {
    getActiveAccountSuspension: async () => ({ reason: 'synthetic restriction', expires_at: '2099-01-01T00:00:00Z' }),
    getSchoolAdminOverview: async () => { reads++; return {}; },
    revokeSchoolRole: async () => { mutations++; return { ok: true }; },
  } });
  const overview = await handler(request('GET', '/api/v1/school/admin/overview'));
  const revoke = await handler(request('PATCH', `/api/v1/role-management/${targetId}`, { action: 'revoke' }));
  assert.deepEqual(overview, { status: 403, body: { ok: false, error: 'account_suspended' } });
  assert.deepEqual(revoke, overview);
  assert.equal(reads, 0);
  assert.equal(mutations, 0);
});

test('a suspended school moderator cannot open queues or decide school content', async () => {
  let reads = 0; let writes = 0;
  const handler = api({ repository: {
    getActiveAccountSuspension: async () => ({ reason: 'synthetic restriction', expires_at: '2099-01-01T00:00:00Z' }),
    listPendingListings: async () => { reads++; return []; },
    moderateListing: async () => { writes++; return true; },
  } });
  const queue = await handler(request('GET', '/api/v1/listings/moderation'));
  const decision = await handler(request('PATCH', `/api/v1/listings/${targetId}/moderation`, { decision: 'approve' }));
  assert.deepEqual(queue, { status: 403, body: { ok: false, error: 'account_suspended' } });
  assert.deepEqual(decision, queue);
  assert.equal(reads, 0);
  assert.equal(writes, 0);
});

test('stale authentication, other roles, self action, invalid duration and contact details are rejected', async () => {
  let mutations = 0;
  const repository = { issueAccountSuspension: async () => { mutations++; return { ok: true }; } };
  const old = api({ authenticatedAt: Math.floor(Date.now() / 1000) - 601, repository });
  assert.equal((await old(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the school group.' }))).body.error, 'fresh_authentication_required');
  const normalSession = api({ authenticatedAt: null, repository });
  assert.equal((await normalSession(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the school group.' }))).body.error, 'fresh_authentication_required');
  const confirmed = api({ authenticatedAt: null, stepUpConfirmedAt: Math.floor(Date.now() / 1000), repository });
  assert.equal((await confirmed(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the school group.' }))).status, 201, 'the API accepts this field only after the runtime signed-cookie verifier attaches it');
  const student = api({ role: 'student', repository });
  assert.equal((await student(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the school group.' }))).status, 403);
  const fresh = api({ repository });
  assert.equal((await fresh(request('PATCH', `/api/v1/suspensions/${admin.id}`, { action: 'issue', duration_hours: 24, reason: 'Repeatedly disrupted the school group.' }))).body.error, 'cannot_suspend_self');
  assert.equal((await fresh(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'issue', duration_hours: 48, reason: 'Repeatedly disrupted the school group.' }))).body.error, 'invalid_duration');
  assert.equal((await fresh(request('PATCH', `/api/v1/suspensions/${targetId}`, { action: 'issue', duration_hours: 24, reason: 'Reach me at 555 123 45678 for details.' }))).body.error, 'invalid_reason');
  assert.equal(mutations, 1);
});

test('school suspension target list is administrator-only and bounded by repository school scope', async () => {
  let lookup;
  const handler = api({ repository: { listSuspensionTargets: async (...args) => { lookup = args; return [{ id: targetId, role: 'student' }]; } } });
  const response = await handler(request('GET', '/api/v1/suspensions/targets'));
  assert.equal(response.status, 200);
  assert.deepEqual(lookup, ['school-a', admin.id]);
  const denied = await api({ role: 'council_member', repository: { listSuspensionTargets: async () => [] } })(request('GET', '/api/v1/suspensions/targets'));
  assert.equal(denied.status, 403);
});

test('school role revocation requires a fresh school-admin session and preserves active accounts', async () => {
  const calls = [];
  const repository = {
    listSchoolRoleTargets: async (...args) => { calls.push(['list', ...args]); return [{ id: targetId, role: 'council_member' }]; },
    revokeSchoolRole: async input => { calls.push(['revoke', input]); return { ok: true, target_id: input.targetId, previous_role: 'council_member', role: 'student' }; },
  };
  const handler = api({ repository });
  const targets = await handler(request('GET', '/api/v1/role-management/targets'));
  assert.equal(targets.status, 200);
  assert.deepEqual(calls[0], ['list', admin.school_id, admin.id]);
  const revoked = await handler(request('PATCH', `/api/v1/role-management/${targetId}`, { action: 'revoke' }));
  assert.equal(revoked.status, 200);
  assert.deepEqual(calls[1], ['revoke', { schoolId: admin.school_id, actorId: admin.id, targetId }]);
  const stale = await api({ authenticatedAt: Math.floor(Date.now() / 1000) - 601, repository })
    (request('PATCH', `/api/v1/role-management/${targetId}`, { action: 'revoke' }));
  assert.equal(stale.status, 403);
  const wrongRole = await api({ role: 'council_member', repository })(request('GET', '/api/v1/role-management/targets'));
  assert.equal(wrongRole.status, 403);
});

test('school target pages validate cursors and preserve administrator school scope', async () => {
  const calls = [];
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'), role: 'council_member',
  }));
  const list = async (...args) => { calls.push(args); return rows; };
  const handler = api({ repository: { listSuspensionTargets: list, listSchoolRoleTargets: list } });
  for (const path of ['/api/v1/suspensions/targets', '/api/v1/role-management/targets']) {
    const page = await handler(request('GET', path));
    assert.equal(page.body.targets.length, 100);
    assert.equal(page.body.next_after, rows[99].id);
    assert.equal(page.body.has_more, true);
    const after = rows[99].id;
    assert.equal((await handler(request('GET', path + '?after=' + after))).status, 200);
    assert.deepEqual(calls.at(-1), ['school-a', admin.id, after]);
    assert.equal((await handler(request('GET', path + '?after=bad'))).status, 400);
    assert.equal((await handler(request('GET', path + '?after=' + after + '&after=' + after))).status, 400);
    assert.equal((await handler(request('GET', path + '?school=other'))).status, 400);
  }
  assert.equal((await api({ role: 'council_member', repository: { listSuspensionTargets: list } })
    (request('GET', '/api/v1/suspensions/targets?after=' + rows[99].id))).status, 403);
});
