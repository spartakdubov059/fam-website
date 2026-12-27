import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegacyLinkChallengeIssuer } from '../services/legacy-link-challenge.mjs';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', seconds = 1800000000;
const target = { issuer: 'https://login.yandex.ru', subject: '123456789', session_issued_at: seconds - 10, step_up_confirmed_at: seconds - 10 };
function fixture(identity = target) {
  const calls = [];
  return { calls, service: createLegacyLinkChallengeIssuer({ now: () => seconds * 1000,
    authenticateTarget: async () => identity, repository: { async issueProofChallenge(input) {
      calls.push(input); return { ok: true, code: 'CHALLENGE_ISSUED' };
    } } }) };
}
test('issues random server challenges bound to the authenticated target', async () => {
  const f = fixture();
  const first = await f.service.issue({ legacyUserId: user }, {}), second = await f.service.issue({ legacyUserId: user }, {});
  assert.match(first.challengeId, /^[0-9a-f]{64}$/); assert.notEqual(first.challengeId, second.challengeId);
  assert.deepEqual(f.calls[0], { challengeId: first.challengeId, legacyUserId: user, issuer: target.issuer, subject: target.subject });
});
test('rejects unverified, stale and client-selected identities before writing', async () => {
  for (const identity of [null, { ...target, issuer: 'https://other.invalid' }, { ...target, step_up_confirmed_at: null },
    { ...target, step_up_confirmed_at: null, authenticated_at: seconds },
    { ...target, step_up_confirmed_at: seconds - 301 }, { ...target, step_up_confirmed_at: seconds + 1 }]) {
    const f = fixture(identity); assert.equal((await f.service.issue({ legacyUserId: user }, {})).ok, false); assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  assert.equal((await f.service.issue({ legacyUserId: user, subject: '999' }, {})).ok, false);
  assert.equal((await f.service.issue({ legacyUserId: 'invalid' }, {})).ok, false); assert.equal(f.calls.length, 0);
});
test('repository failures do not expose internal details', async () => {
  const service = createLegacyLinkChallengeIssuer({ authenticateTarget: async () => target, now: () => seconds * 1000,
    repository: { issueProofChallenge: async () => { throw Error('private'); } } });
  assert.deepEqual(await service.issue({ legacyUserId: user }, {}), { ok: false, code: 'LINK_UNAVAILABLE' });
});
