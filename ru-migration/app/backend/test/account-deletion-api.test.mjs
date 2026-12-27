import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createAccountDeletionApi } from '../services/account-deletion-api.mjs';

const now = Date.parse('2027-01-01T00:00:00.000Z');
const identity = { issuer: 'https://id.yandex.ru', subject: 'synthetic-subject', authenticated_at: Math.floor(now / 1000) };
const actor = { id: '11111111-1111-4111-8111-111111111111', school_id: 'school-a', role: 'student' };
const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
function request(body = { confirmation: 'УДАЛИТЬ МОЙ АККАУНТ', expected_account_id: actor.id }) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'DELETE'; req.url = '/api/v1/me/account'; req.headers = {};
  return req;
}
function reviewRequest(body = { decision: 'approve', confirmation: 'УДАЛИТЬ АККАУНТ УЧАСТНИКА' }) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'PATCH'; req.url = '/api/v1/deletion-requests/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; req.headers = {};
  return req;
}
function adminDeleteRequest(targetId = '22222222-2222-4222-8222-222222222222', body = { confirmation: 'УДАЛИТЬ АККАУНТ УЧАСТНИКА' }) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = 'DELETE'; req.url = `/api/v1/school/accounts/${targetId}`; req.headers = {};
  return req;
}
function api({ authenticated = identity, resolvedActor = actor, repository = {}, pendingImages = {}, clock = now } = {}) {
  return createAccountDeletionApi({
    authenticate: async () => authenticated,
    resolveActor: async () => resolvedActor,
    repository: { getActiveAccountSuspension: async () => null, listAccountMediaKeys: async () => [], ...repository },
    pendingImages: {
      listAccountObjects: async (userId, ownedKeys = []) => [...new Set([
        ...await pendingImages.listUserObjects(userId), ...ownedKeys,
      ])],
      ...pendingImages,
    },
    now: () => clock,
  });
}

test('account deletion requires fresh Yandex authentication and the exact confirmation phrase', async () => {
  let calls = 0;
  const handler = api({
    authenticated: { ...identity, authenticated_at: Math.floor(now / 1000) - 601 },
    repository: { beginAccountDeletion: async () => { calls++; } },
  });
  assert.equal((await handler(request())).status, 403);
  const noPhrase = await api({ repository: { beginAccountDeletion: async () => { calls++; } } })(request({ confirmation: 'удалить', expected_account_id: actor.id }));
  assert.equal(noPhrase.status, 400);
  assert.equal(calls, 0);
});

test('self deletion cannot target a different account after a session switch', async () => {
  let began = 0;
  const handler = api({ repository: { beginAccountDeletion: async () => { began++; } } });
  const missing = await handler(request({ confirmation: 'УДАЛИТЬ МОЙ АККАУНТ' }));
  const changed = await handler(request({ confirmation: 'УДАЛИТЬ МОЙ АККАУНТ',
    expected_account_id: '22222222-2222-4222-8222-222222222222' }));
  assert.deepEqual(missing, { status: 400, body: { ok: false, error: 'account_confirmation_required' } });
  assert.deepEqual(changed, { status: 409, body: { ok: false, error: 'account_changed' } });
  assert.equal(began, 0);
});

test('ordinary Yandex sessions and OAuth consent refresh do not satisfy fresh authentication', async () => {
  const ordinary = api({ authenticated: { ...identity, authenticated_at: null, session_issued_at: Math.floor(now / 1000) } });
  assert.equal((await ordinary(request())).body.error, 'fresh_authentication_required');
  const confirmed = api({ authenticated: { ...identity, authenticated_at: null, step_up_confirmed_at: Math.floor(now / 1000) } });
  assert.notEqual((await confirmed(request())).body.error, 'fresh_authentication_required', 'only the signed backend cookie may supply this timestamp');
});

test('account deletion deactivates first, removes every listed object, then clears YDB records', async () => {
  const calls = [];
  const handler = api({
    repository: {
      beginAccountDeletion: async input => { calls.push(['begin', input]); return { ok: true, school_id: actor.school_id, claim_token: 'claim-a' }; },
      finishAccountDeletion: async input => { calls.push(['finish', input]); return { ok: true, deleted: true }; },
      restoreAccountAfterDeletionFailure: async input => { calls.push(['restore', input]); return true; },
    },
    pendingImages: {
      listUserObjects: async userId => { calls.push(['list', userId]); return [key]; },
      delete: async imageKey => { calls.push(['delete', imageKey]); },
    },
  });
  const response = await handler(request());
  assert.deepEqual(response, { status: 200, body: { ok: true, deleted: true, removed_images: 1 } });
  assert.deepEqual(calls.map(call => call[0]), ['begin', 'list', 'delete', 'finish']);
  assert.equal(calls[0][1].userId, actor.id);
  assert.equal(calls[3][1].schoolId, actor.school_id);
});

test('account deletion refuses storage adapters without linked-media inventory support', async () => {
  let began = false;
  const response = await api({ repository: {
    beginAccountDeletion: async () => { began = true; }, finishAccountDeletion: async () => ({ ok: true }),
    restoreAccountAfterDeletionFailure: async () => true,
  }, pendingImages: { listAccountObjects: undefined, listUserObjects: async () => [], delete: async () => {} } })(request());
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'private_storage_unavailable');
  assert.equal(began, false);
});

test('last school administrator cannot delete the account', async () => {
  const handler = api({ repository: {
    beginAccountDeletion: async () => ({ ok: false, code: 'last_school_admin' }),
    finishAccountDeletion: async () => ({ ok: false }),
    restoreAccountAfterDeletionFailure: async () => true,
  }, pendingImages: { listUserObjects: async () => [], delete: async () => {} } });
  assert.deepEqual(await handler(request()), { status: 409, body: { ok: false, error: 'last_school_admin' } });
});

test('suspension blocks school-admin deletion actions but preserves self-deletion', async () => {
  let destructiveCalls = 0;
  const repository = {
    getActiveAccountSuspension: async () => ({ reason: 'test', expires_at: '2099-01-01T00:00:00Z' }),
    beginAccountDeletion: async () => { destructiveCalls++; return { ok: true, school_id: actor.school_id, claim_token: 'self-claim' }; },
    beginAdminAccountDeletion: async () => { destructiveCalls++; return { ok: true }; },
    beginRequestedAccountDeletion: async () => { destructiveCalls++; return { ok: true }; },
    finishAccountDeletion: async () => { destructiveCalls++; return { ok: true, deleted: true }; },
    restoreAccountAfterDeletionFailure: async () => true,
    restoreRequestedAccountDeletion: async () => true,
  };
  const suspendedAdmin = { ...actor, role: 'school_admin' };
  const images = { listUserObjects: async () => [], delete: async () => {} };
  const adminDelete = await api({ resolvedActor: suspendedAdmin, repository, pendingImages: images })(adminDeleteRequest());
  const review = await api({ resolvedActor: suspendedAdmin, repository, pendingImages: images })(reviewRequest({ decision: 'reject' }));
  assert.deepEqual(adminDelete, { status: 403, body: { ok: false, error: 'account_suspended' } });
  assert.deepEqual(review, adminDelete);
  assert.equal(destructiveCalls, 0);

  const selfDelete = await api({ repository, pendingImages: images })(request());
  assert.equal(selfDelete.status, 200, 'an account owner can still delete their own account while suspended');
  assert.equal(destructiveCalls, 2);
});

test('inventory failure before storage deletion restores the profile', async () => {
  const calls = [];
  const handler = api({ repository: {
    beginAccountDeletion: async () => ({ ok: true, school_id: actor.school_id, claim_token: 'claim-a' }),
    finishAccountDeletion: async () => { throw new Error('must not finalize'); },
    restoreAccountAfterDeletionFailure: async input => { calls.push(input); return true; },
  }, pendingImages: { listUserObjects: async () => { throw new Error('storage offline'); }, delete: async () => {} } });
  assert.equal((await handler(request())).status, 503);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].userId, actor.id);
});

test('partial object cleanup never reactivates the account', async () => {
  const calls = [];
  let deleted = 0;
  const secondKey = 'pending/11111111-1111-4111-8111-111111111111/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp';
  const handler = api({ repository: {
    beginAccountDeletion: async () => ({ ok: true, school_id: actor.school_id, claim_token: 'claim-a' }),
    finishAccountDeletion: async () => { throw new Error('database unavailable'); },
    restoreAccountAfterDeletionFailure: async input => { calls.push(input); return true; },
  }, pendingImages: {
    listUserObjects: async () => [key, secondKey],
    delete: async () => { deleted++; if (deleted === 2) throw new Error('storage offline'); },
  } });
  assert.equal((await handler(request())).status, 503);
  assert.equal(deleted, 2);
  assert.equal(calls.length, 0, 'profile remains inactive after destructive cleanup begins');
});

test('unexpected keys in the account storage inventory are never deleted', async () => {
  let deleted = false; let restored = false;
  const handler = api({ repository: {
    beginAccountDeletion: async () => ({ ok: true, school_id: actor.school_id, claim_token: 'claim-a' }),
    finishAccountDeletion: async () => ({ ok: true }),
    restoreAccountAfterDeletionFailure: async () => { restored = true; },
  }, pendingImages: { listUserObjects: async () => ['pending/22222222-2222-4222-8222-222222222222/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp'], delete: async () => { deleted = true; } } });
  assert.equal((await handler(request())).status, 503);
  assert.equal(deleted, false);
  assert.equal(restored, true);
});

test('school administrator approval freshly authenticates, deactivates, cleans storage and finalizes the same-school request', async () => {
  const targetId = '22222222-2222-4222-8222-222222222222';
  const targetKey = `pending/${targetId}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const calls = [];
  const handler = api({ resolvedActor: { ...actor, role: 'school_admin', id: '33333333-3333-4333-8333-333333333333' }, repository: {
    beginRequestedAccountDeletion: async input => { calls.push(['begin', input]); return { ok: true, id: targetId, issuer: identity.issuer, subject: 'target-subject', school_id: actor.school_id, claim_token: 'claim-a' }; },
    finishAccountDeletion: async input => { calls.push(['finish', input]); return { ok: true, deleted: true }; },
    restoreRequestedAccountDeletion: async input => { calls.push(['restore', input]); return true; },
  }, pendingImages: {
    listUserObjects: async id => { calls.push(['list', id]); return [targetKey]; },
    delete: async imageKey => { calls.push(['delete', imageKey]); },
  } });
  const response = await handler(reviewRequest());
  assert.deepEqual(response, { status: 200, body: { ok: true, deleted: true, removed_images: 1 } });
  assert.deepEqual(calls.map(call => call[0]), ['begin', 'list', 'delete', 'finish']);
  assert.equal(calls[0][1].reviewerId, '33333333-3333-4333-8333-333333333333');
  assert.equal(calls[3][1].claimToken, 'claim-a');
});

test('request approval rejects stale authentication and restores both request and profile after storage failure', async () => {
  const targetId = '22222222-2222-4222-8222-222222222222';
  const restored = [];
  const admin = { ...actor, role: 'school_admin', id: '33333333-3333-4333-8333-333333333333' };
  const stale = await api({ authenticated: { ...identity, authenticated_at: Math.floor(now / 1000) - 601 }, resolvedActor: admin,
    repository: { beginRequestedAccountDeletion: async () => { throw new Error('must not begin'); } } })(reviewRequest());
  assert.deepEqual(stale, { status: 403, body: { ok: false, error: 'fresh_authentication_required' } });

  const response = await api({ resolvedActor: admin, repository: {
    beginRequestedAccountDeletion: async () => ({ ok: true, id: targetId, issuer: identity.issuer, subject: 'target-subject', school_id: actor.school_id, claim_token: 'claim-a' }),
    finishAccountDeletion: async () => { throw new Error('must not finalize'); },
    restoreRequestedAccountDeletion: async input => { restored.push(input); return true; },
  }, pendingImages: { listUserObjects: async () => { throw new Error('storage offline'); }, delete: async () => {} } })(reviewRequest());
  assert.equal(response.status, 503);
  assert.equal(restored.length, 1, 'inventory failure before deletion restores the target and request');
  assert.equal(restored[0].targetId, targetId);
});

test('direct school-admin deletion requires fresh authentication and never deletes self', async () => {
  const admin = { ...actor, role: 'school_admin', id: '33333333-3333-4333-8333-333333333333' };
  let begins = 0;
  const stale = await api({ authenticated: { ...identity, authenticated_at: Math.floor(now / 1000) - 601 }, resolvedActor: admin,
    repository: { beginAdminAccountDeletion: async () => { begins++; } } })(adminDeleteRequest());
  assert.deepEqual(stale, { status: 403, body: { ok: false, error: 'fresh_authentication_required' } });
  const self = await api({ resolvedActor: admin, repository: { beginAdminAccountDeletion: async () => { begins++; } } })(adminDeleteRequest(admin.id));
  assert.deepEqual(self, { status: 403, body: { ok: false, error: 'cannot_delete_self' } });
  assert.equal(begins, 0);
});

test('direct school-admin deletion deactivates only the eligible same-school account, removes its files and writes the audit', async () => {
  const targetId = '22222222-2222-4222-8222-222222222222';
  const targetKey = `pending/${targetId}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const admin = { ...actor, role: 'school_admin', id: '33333333-3333-4333-8333-333333333333' };
  const calls = [];
  const response = await api({ resolvedActor: admin, repository: {
    beginAdminAccountDeletion: async input => { calls.push(['begin', input]); return { ok: true, id: targetId, issuer: identity.issuer, subject: 'target-subject', school_id: actor.school_id, role: 'student', claim_token: 'claim-a' }; },
    finishAccountDeletion: async input => { calls.push(['finish', input]); return { ok: true, deleted: true }; },
    restoreAccountAfterDeletionFailure: async input => { calls.push(['restore', input]); return true; },
  }, pendingImages: {
    listUserObjects: async id => { calls.push(['list', id]); return [targetKey]; },
    delete: async keyName => { calls.push(['delete', keyName]); },
  } })(adminDeleteRequest());
  assert.deepEqual(response, { status: 200, body: { ok: true, deleted: true, removed_images: 1 } });
  assert.deepEqual(calls.map(call => call[0]), ['begin', 'list', 'delete', 'finish']);
  assert.equal(calls[3][1].claimToken, 'claim-a');
});

test('confirmed deletion removes archived photos and rejects foreign archive keys before any deletion', async () => {
  const archive = `legacy-event-images/${actor.id}/${'a'.repeat(20)}-${'b'.repeat(64)}.png`;
  for (const foreign of [false, true]) {
    const deleted = [];
    let finished = false, restored = false;
    const handler = api({ repository: {
      beginAccountDeletion: async () => ({ ok: true, claim_token: 'claim-a' }),
      finishAccountDeletion: async () => { finished = true; return { ok: true }; },
      restoreAccountAfterDeletionFailure: async () => { restored = true; },
    }, pendingImages: {
      listAccountObjects: async () => [key, foreign ? archive.replace(actor.id, '22222222-2222-4222-8222-222222222222') : archive],
      delete: async k => deleted.push(k),
    } });
    const result = await handler(request());
    assert.equal(result.status, foreign ? 503 : 200);
    assert.deepEqual(deleted, foreign ? [] : [key, archive]);
    assert.equal(finished, !foreign);
    assert.equal(restored, foreign);
  }
});
