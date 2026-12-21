import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assessRuEvidence, ruStageDurations, scoreRuHistoricalAttempt } from './ru-sdlc-evidence.mjs';

const revision = 'a'.repeat(40), base = 'b'.repeat(40);
const entry = { revision, reference: 'test:1' };
const task = () => ({ owner: 'developer', risk: 'standard', scope: 'candidate', revision,
  criteria: ['access'], checks: [{ ...entry, criterion: 'access', result: 'pass' }],
  review: { ...entry, reviewer: 'tester', result: 'pass' },
  result: { ...entry, verifier: 'tester', result: 'verified', scope: 'candidate' } });

test('candidate evidence is advisory and tied to the exact revision', () => {
  assert.equal(assessRuEvidence(task()).decision, 'evidence_present');
  assert.equal(assessRuEvidence(task()).release_authorized, false);
  const stale = task(); stale.checks[0].revision = base;
  assert.ok(assessRuEvidence(stale).missing.includes('check:access'));
  const duplicate = task(); duplicate.checks.push(duplicate.checks[0]);
  assert.ok(assessRuEvidence(duplicate).missing.includes('check:access'));
});

test('self review and missing critical or release approval remain unconfirmed', () => {
  const self = task(); self.review.reviewer = self.owner; self.result.verifier = self.owner;
  assert.deepEqual(assessRuEvidence(self).missing, ['independent_review', 'verified_result']);
  const critical = task(); critical.risk = 'critical';
  assert.ok(assessRuEvidence(critical).missing.includes('owner_approval'));
  critical.approval = { ...entry, role: 'owner', approver: 'owner', result: 'approved' };
  assert.equal(assessRuEvidence(critical).decision, 'evidence_present');
  const released = task(); released.scope = 'released'; released.result.scope = 'released';
  assert.ok(assessRuEvidence(released).missing.includes('owner_approval'));
});

test('historical correction needs a failing baseline, passing candidate and independent proof', () => {
  const item = { base_revision: base, criterion: 'access', risk: 'standard' };
  const t = task();
  const attempt = { ...t, finding: { revision: base, criterion: 'access', reference: 'finding:1' },
    before: { revision: base, criterion: 'access', reference: 'test:before', result: 'fail' },
    after: t.checks[0] };
  assert.equal(scoreRuHistoricalAttempt(item, attempt).proved, true);
  assert.equal(scoreRuHistoricalAttempt(item, { ...attempt, before: { ...attempt.before, result: 'pass' } }).corrected, false);
  assert.equal(scoreRuHistoricalAttempt(item, { ...attempt, review: null }).proved, false);
});

test('stage durations preserve unknown and reversed intervals', () => {
  const result = ruStageDurations({ requested: '2026-01-01T00:00:00Z', planned: '2026-01-01T00:00:02Z',
    built: '2025-01-01T00:00:00Z' });
  assert.equal(result.requested_to_planned, 2000);
  assert.equal(result.planned_to_built, null);
  assert.equal(result.built_to_tested, null);
});

test('CLI reports unverified evidence and rejects malformed input', () => {
  const path = fileURLToPath(new URL('./ru-sdlc-evidence.mjs', import.meta.url));
  const run = (args, input) => spawnSync(process.execPath, [path, ...args], { input, encoding: 'utf8' });
  const checked = run([], JSON.stringify(task()));
  assert.equal(checked.status, 0);
  assert.equal(JSON.parse(checked.stdout).mode, 'advisory_unverified');
  const invalid = run(['--score'], '{');
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /INVALID_EVIDENCE_INPUT/);
});
