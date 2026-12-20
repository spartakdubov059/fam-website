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
        if (!result.ok) { pending++; continue; }
        if (result.number !== candidate.number || result.sha !== candidate.sha
            || result.reason !== 'checks_passed' || !['not_verified', 'verified'].includes(result.codeReview)
            || !Array.isArray(result.checks) || result.checks.length !== 4
            || result.checks.some(c => c.passed !== true)) { unavailable++; continue; }
        if (await queue.recordRuPrChecks(candidate)) passed++;
        else pending++;
      } catch { unavailable++; }
    }
    return Object.freeze({ passed, pending, unavailable, approval_changed: false });
  };
}
