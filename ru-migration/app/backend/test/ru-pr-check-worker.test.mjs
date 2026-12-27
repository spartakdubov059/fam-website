import test from 'node:test';
import assert from 'node:assert/strict';
import { REQUIRED_RU_WORKFLOWS } from '../services/ru-pr-check-evidence.mjs';
import { createRuPrCheckWorker } from '../services/ru-pr-check-worker.mjs';

test('only verified checks are recorded, failures never change approval', async () => {
  const recorded = [];
  const candidates = [1, 2, 3].map(number => ({ id: String(number), number, sha: 'a'.repeat(40) }));
  const run = createRuPrCheckWorker({
    queue: { listRuPrCheckCandidates: async () => candidates,
      recordRuPrChecks: async (candidate, observation) => {
        assert.equal(observation.revision, candidate.sha);
        assert.equal(observation.independent_review, 'verified');
        assert.equal(observation.owner_approval, 'verified');
        assert.equal(observation.release_authorized, false);
        recorded.push(candidate); return true;
      } },
    verify: async ({ number, sha }) => {
      if (number === 2) return { ok: false };
      if (number === 3) throw new Error('offline');
      return { ok: true, reason: 'checks_passed', number, sha, codeReview: 'verified', ownerApproval: 'verified',
        checks: REQUIRED_RU_WORKFLOWS.map(({ name }) => ({ name, passed: true })) };
    },
  });
  assert.deepEqual(await run(), { passed: 1, pending: 1, unavailable: 1, approval_changed: false });
  assert.deepEqual(recorded, [candidates[0]]);
});

test('failed and unavailable verifiers invalidate previous observations', async () => {
  const invalidated = [];
  const candidates = [1, 2].map(number => ({ id: String(number), number, sha: 'a'.repeat(40) }));
  const run = createRuPrCheckWorker({
    queue: { listRuPrCheckCandidates: async () => candidates, recordRuPrChecks: async () => true,
      recordRuPrUnverified: async candidate => { invalidated.push(candidate.number); return true; } },
    verify: async ({ number }) => { if (number === 2) throw Error('offline'); return { ok: false }; },
  });
  assert.deepEqual(await run(), { passed: 0, pending: 1, unavailable: 1, approval_changed: false });
  assert.deepEqual(invalidated, [1, 2]);
});


test('malformed successful evidence invalidates an earlier observation', async () => {
  const candidate={id:'task',number:167,sha:'a'.repeat(40)}, invalidated=[];
  const run=createRuPrCheckWorker({
    queue:{listRuPrCheckCandidates:async()=>[candidate],
      recordRuPrChecks:async()=>{throw Error('must not record invalid evidence');},
      recordRuPrUnverified:async item=>{invalidated.push(item);return true;}},
    verify:async()=>({ok:true,reason:'checks_passed',number:167,sha:'b'.repeat(40)})
  });
  assert.deepEqual(await run(),{passed:0,pending:0,unavailable:1,approval_changed:false});
  assert.deepEqual(invalidated,[candidate]);
});
