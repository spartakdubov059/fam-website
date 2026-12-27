import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createListingsApi } from '../services/listings-api.mjs';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function request(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]); req.method = 'POST'; req.url = '/api/v1/moderation/advice'; return req;
}
test('advice is scoped to the authorized school and cannot publish or read private messages as council', async () => {
  let actor = { id: 'moderator', school_id: 'school-a', role: 'council_member' };
  const reads = [], classified = [];
  const handler = createListingsApi({ authenticate: async () => ({}), resolveActor: async () => actor,
    repository: { getActiveAccountSuspension: async () => null, getPendingModerationText: async input => {
      reads.push(input); return input.schoolId === 'school-a' ? 'Тестовый текст' : null; } },
    moderationAdvisor: { advise: async text => { classified.push(text); return { scores: { threat: 0.1 } }; } } });
  assert.equal((await handler(request({ kind: 'message', id }))).status, 403);
  assert.equal(reads.length, 0);
  const listing = await handler(request({ kind: 'listing', id }));
  assert.equal(listing.status, 200); assert.equal(listing.body.advisory_only, true);
  assert.deepEqual(reads[0], { kind: 'listing', id, schoolId: 'school-a' });
  assert.deepEqual(classified, ['Тестовый текст']);
  actor = { ...actor, school_id: 'school-b', role: 'school_admin' };
  assert.equal((await handler(request({ kind: 'message', id }))).status, 404);
  assert.equal(classified.length, 1);
  actor = { ...actor, role: 'student' };
  assert.equal((await handler(request({ kind: 'listing', id }))).status, 403);
});
test('disabled or failing advisor leaves manual moderation available', async () => {
  const base = { authenticate: async () => ({}), resolveActor: async () => ({ id: 'admin', school_id: 'school', role: 'school_admin' }),
    repository: { getActiveAccountSuspension: async () => null, getPendingModerationText: async () => 'Текст' } };
  assert.equal((await createListingsApi(base)(request({ kind: 'listing', id }))).status, 503);
  const failing = createListingsApi({ ...base, moderationAdvisor: { advise: async () => { throw Error('private'); } } });
  assert.deepEqual((await failing(request({ kind: 'listing', id }))).body, { ok: false, error: 'advice_unavailable' });
  assert.equal((await failing(request({ kind: 'listing', id, text: 'injected' }))).status, 400);
});

test('a stalled local model returns unavailable without changing moderation state', async () => {
  let reads = 0, writes = 0;
  const handler = createListingsApi({ authenticate: async () => ({}),
    resolveActor: async () => ({ id: 'admin', school_id: 'school', role: 'school_admin' }),
    repository: { getActiveAccountSuspension: async () => null,
      getPendingModerationText: async () => { reads++; return 'Синтетический текст'; },
      moderateListing: async () => { writes++; } },
    moderationAdvisor: { advise: async () => new Promise(() => {}) }, moderationAdviceTimeoutMs: 20 });
  assert.deepEqual(await handler(request({ kind: 'listing', id })), {
    status: 503, body: { ok: false, error: 'advice_unavailable' },
  });
  assert.equal(reads, 1);
  assert.equal(writes, 0);
});
