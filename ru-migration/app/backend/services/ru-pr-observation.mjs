import { REQUIRED_RU_WORKFLOWS } from './ru-pr-check-evidence.mjs';

// Advisory snapshot only. The verifier obtains evidence from GitHub and trusted
// operator configuration. No observation authorizes approval, merge or release.
export function buildRuPrObservation(candidate, evidence) {
  const sha = candidate?.sha;
  if (!Number.isSafeInteger(candidate?.number) || candidate.number < 1 || candidate.number > 99_999_999
      || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)
      || evidence?.ok !== true || evidence.reason !== 'checks_passed'
      || evidence.number !== candidate.number || evidence.sha !== sha
      || !Array.isArray(evidence.checks) || evidence.checks.length !== REQUIRED_RU_WORKFLOWS.length
      || !REQUIRED_RU_WORKFLOWS.every(({ name }) => evidence.checks.filter(c => c?.name === name && c.passed === true).length === 1)
      || !['verified', 'not_verified'].includes(evidence.codeReview)
      || !['verified', 'not_verified'].includes(evidence.ownerApproval)) return null;
  // A verified owner approval is meaningful only alongside independent review.
  if (evidence.ownerApproval === 'verified' && evidence.codeReview !== 'verified') return null;
  return Object.freeze({ revision: sha, checks: 'verified', independent_review: evidence.codeReview,
    owner_approval: evidence.ownerApproval, release: 'not_verified', release_authorized: false });
}
