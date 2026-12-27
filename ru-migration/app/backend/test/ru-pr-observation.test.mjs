import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRuPrObservation } from '../services/ru-pr-observation.mjs';
import { REQUIRED_RU_WORKFLOWS } from '../services/ru-pr-check-evidence.mjs';
const candidate = { number: 167, sha: 'a'.repeat(40) };
const evidence = () => ({ ...candidate, ok: true, reason: 'checks_passed',
  checks: REQUIRED_RU_WORKFLOWS.map(({ name }) => ({ name, passed: true })),
  codeReview: 'not_verified', ownerApproval: 'not_verified' });
test('successful CI alone never authorizes release or independent review', () => {
  const result = buildRuPrObservation(candidate, evidence());
  assert.equal(result.checks, 'verified');
  assert.equal(result.independent_review, 'not_verified');
  assert.equal(result.release_authorized, false);
});
test('rejects mismatched revisions, duplicate checks and unsupported approvals', () => {
  assert.equal(buildRuPrObservation(candidate, { ...evidence(), sha: 'b'.repeat(40) }), null);
  const duplicate = evidence(); duplicate.checks[1] = duplicate.checks[0];
  assert.equal(buildRuPrObservation(candidate, duplicate), null);
  assert.equal(buildRuPrObservation(candidate, { ...evidence(), ownerApproval: 'verified' }), null);
  assert.equal(buildRuPrObservation(candidate, { ...evidence(), codeReview: 'verified', ownerApproval: 'verified' }).release_authorized, false);
});
