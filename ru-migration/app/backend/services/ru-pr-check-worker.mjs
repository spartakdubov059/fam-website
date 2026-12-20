import { buildRuPrObservation } from './ru-pr-observation.mjs';
export function createRuPrCheckWorker({ queue, verify } = {}) {
  if (typeof queue?.listRuPrCheckCandidates !== 'function' || typeof queue?.recordRuPrChecks !== 'function'
      || typeof verify !== 'function') throw new TypeError('PR checker dependencies required');
  return async function runRuPrCheckWorker() {
    const candidates = await queue.listRuPrCheckCandidates();
    if (!Array.isArray(candidates) || candidates.length > 3) throw new Error('invalid_pr_candidates');
    let passed = 0;
    let pending = 0;
    let unavailable = 0;
    for (const candidate of candidates) {
      try {
        const result = await verify({ number: candidate.number, sha: candidate.sha });
        if (!result.ok) {
          if (typeof queue.recordRuPrUnverified === 'function') await queue.recordRuPrUnverified(candidate);
          pending++; continue;
        }
        const observation = buildRuPrObservation(candidate, result);
        if (!observation) {
          // Malformed or mismatched evidence cannot leave an older verified
          // observation looking current for this revision.
          if (typeof queue.recordRuPrUnverified === 'function') await queue.recordRuPrUnverified(candidate);
          unavailable++; continue;
        }
        if (await queue.recordRuPrChecks(candidate, observation)) passed++;
        else pending++;
      } catch {
        // An unavailable verifier cannot establish current evidence.
        try { if (typeof queue.recordRuPrUnverified === 'function') await queue.recordRuPrUnverified(candidate); } catch {}
        unavailable++;
      }
    }
    return Object.freeze({ passed, pending, unavailable, approval_changed: false });
  };
}
