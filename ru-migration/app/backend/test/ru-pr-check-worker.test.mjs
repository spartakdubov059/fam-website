import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuPrCheckWorker } from '../services/ru-pr-check-worker.mjs';

test('only verified checks are recorded, failures never change approval', async () => {
  const recorded = [];
  const candidates = [1, 2, 3].map(number => ({ id: String(number), number, sha: 'a'.repeat(40) }));
  const run = createRuPrCheckWorker({
    queue: { listRuPrCheckCandidates: async () => candidates,
      recordRuPrChecks: async candidate => { recorded.push(candidate); return true; } },
    verify: async ({ number, sha }) => {
      if (number === 2) return { ok: false };
      if (number === 3) throw new Error('offline');
      return { ok: true, reason: 'checks_passed', number, sha, codeReview: 'verified', ownerApproval: 'verified',
        checks: Array.from({ length: 4 }, () => ({ passed: true })) };
    },
  });
  assert.deepEqual(await run(), { passed: 1, pending: 1, unavailable: 1, approval_changed: false });
  assert.deepEqual(recorded, [candidates[0]]);
});
