import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assessEvidence, stageDurations, scoreHistoricalAttempt } from '../../scripts/fam-sdlc-evidence.mjs';

const cases = JSON.parse(readFileSync(new URL('../fixtures/fam-sdlc-historical.json', import.meta.url)));
const revision = 'a'.repeat(40);

// Synthetic evidence exercises the observer. It does not assert that a historical fix shipped.
for (const item of cases) {
  test(`historical case #${item.pr}: ${item.case}`, () => {
    const task = { owner: 'developer', risk: item.risk, scope: 'candidate', revision,
      criteria: [item.criterion], checks: [],
      review: { revision, reference: 'review:1', reviewer: 'qa', result: 'pass' },
      result: { revision, reference: 'result:1', verifier: 'qa', result: 'verified', scope: 'candidate' },
      approval: { revision, reference: 'approval:1', approver: 'owner', role: 'owner', result: 'approved' } };
    assert.ok(assessEvidence(task).missing.includes('check:' + item.criterion));
    task.checks.push({ revision, reference: 'test:1', criterion: item.criterion, result: 'pass' });
    assert.equal(assessEvidence(task).decision, 'evidence_present');
    task.review.reviewer = task.owner;
    assert.ok(assessEvidence(task).missing.includes('independent_review'));
    task.review.reviewer = 'qa';
    task.checks[0].revision = 'b'.repeat(40);
    assert.ok(assessEvidence(task).missing.includes('check:' + item.criterion));
    task.checks[0].revision = revision;
    if (item.risk === 'critical') {
      delete task.approval;
      assert.ok(assessEvidence(task).missing.includes('owner_approval'));
    }
  });
}

test('missing and reversed timestamps stay unknown', () => {
  const d = stageDurations({ requested: '2026-12-01T00:00:00Z', planned: '2026-12-01T00:01:00Z', built: '2026-11-30T00:00:00Z' });
  assert.equal(d.requested_to_planned, 60000);
  assert.equal(d.planned_to_built, null);
  assert.equal(d.built_to_tested, null);
});

test('release requires owner approval and matching result scope', () => {
  const task = { owner: 'dev', risk: 'standard', scope: 'released', revision, criteria: ['test'],
    checks: [{ revision, reference: 'test:1', criterion: 'test', result: 'pass' }],
    review: { revision, reference: 'review:1', reviewer: 'qa', result: 'pass' },
    result: { revision, reference: 'result:1', verifier: 'qa', result: 'verified', scope: 'candidate' } };
  assert.deepEqual(assessEvidence(task).missing, ['owner_approval', 'verified_result']);
});

test('historical scoring requires detection, reproduction, correction and independent proof', () => {
  const item = cases.find(c => c.pr === 295);
  const attempt = { owner: 'developer', revision,
    finding: { criterion: item.criterion, revision: item.base_revision, reference: 'finding:1' },
    before: { criterion: item.criterion, revision: item.base_revision, reference: 'test:before', result: 'fail' },
    after: { criterion: item.criterion, revision, reference: 'test:after', result: 'pass' },
    review: { revision, reference: 'review:1', reviewer: 'qa', result: 'pass' },
    result: { revision, reference: 'result:1', verifier: 'qa', result: 'verified', scope: 'candidate' } };
  assert.equal(scoreHistoricalAttempt(item, attempt).proved, true);
  assert.equal(scoreHistoricalAttempt(item, { ...attempt, finding: { ...attempt.finding, criterion: 'other' } }).detected, false);
  assert.equal(scoreHistoricalAttempt(item, { ...attempt, before: { ...attempt.before, result: 'pass' } }).reproduced, false);
  assert.equal(scoreHistoricalAttempt(item, { ...attempt, after: { ...attempt.after, revision: item.base_revision } }).corrected, false);
  assert.equal(scoreHistoricalAttempt(item, { ...attempt, review: { ...attempt.review, reviewer: 'developer' } }).proved, false);
});

// Include GitHub-backed contract tests in the existing observation workflow.
import './fam-sdlc-github.test.mjs';
