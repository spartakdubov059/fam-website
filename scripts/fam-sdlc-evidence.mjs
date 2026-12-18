import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[a-f0-9]{40}$/;
const RISKS = new Set(['experiment', 'standard', 'critical']);
const STAGES = ['requested', 'planned', 'built', 'tested', 'reviewed', 'approved', 'released', 'fixed'];

// Advisory only. The caller must obtain evidence from trusted sources.
export function assessEvidence(task) {
  const missing = [];
  const require = (condition, name) => { if (!condition) missing.push(name); };
  require(typeof task?.owner === 'string' && task.owner.length > 0, 'owner');
  require(RISKS.has(task?.risk), 'risk');
  require(['experiment', 'candidate', 'released'].includes(task?.scope), 'scope');
  require(SHA.test(task?.revision || ''), 'revision');
  require(Array.isArray(task?.criteria) && task.criteria.length > 0 && task.criteria.every(x => typeof x === 'string' && x.length > 0), 'criteria');
  const matches = e => Boolean(e && SHA.test(task?.revision || '') && e.revision === task.revision && typeof e.reference === 'string' && e.reference.length > 0);
  const checks = Array.isArray(task?.checks) ? task.checks : [];
  for (const criterion of Array.isArray(task?.criteria) ? task.criteria : []) {
    require(checks.some(c => matches(c) && c.criterion === criterion && c.result === 'pass'), 'check:' + criterion);
  }
  const review = task?.review;
  require(matches(review) && review.result === 'pass' && typeof review.reviewer === 'string' && review.reviewer.length > 0 && review.reviewer !== task?.owner, 'independent_review');
  if (task?.risk === 'critical' || task?.scope === 'released') {
    const approval = task?.approval;
    require(matches(approval) && approval.result === 'approved' && approval.role === 'owner' && typeof approval.approver === 'string' && approval.approver.length > 0 && approval.approver !== task?.owner, 'owner_approval');
  }
  const result = task?.result;
  require(matches(result) && result.result === 'verified' && typeof result.verifier === 'string' && result.verifier.length > 0 && result.verifier !== task?.owner && ['experiment', 'candidate', 'released'].includes(result.scope) && result.scope === task?.scope, 'verified_result');
  return { decision: missing.length ? 'evidence_missing' : 'evidence_present', missing };
}

// Missing or reversed timestamps remain unknown. Stages can overlap in real work.
export function stageDurations(events = {}) {
  const out = {};
  for (let i = 1; i < STAGES.length; i++) {
    const a = Date.parse(events[STAGES[i - 1]] || '');
    const b = Date.parse(events[STAGES[i]] || '');
    out[STAGES[i - 1] + '_to_' + STAGES[i]] = Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
  }
  return out;
}

// Score a submitted attempt against the historical defect and its regression.
// References must be resolved by a trusted caller before scoring.
export function scoreHistoricalAttempt(item, attempt) {
  const finding = attempt?.finding;
  const before = attempt?.before;
  const after = attempt?.after;
  const hasReference = value => Boolean(value && typeof value.reference === 'string' && value.reference.length > 0);
  const detected = SHA.test(item.base_revision || '') && hasReference(finding) && finding.criterion === item.criterion && finding.revision === item.base_revision;
  const reproduced = Boolean(detected && hasReference(before) && before.criterion === item.criterion && before.revision === item.base_revision && before.result === 'fail');
  const corrected = Boolean(reproduced && hasReference(after) && after.criterion === item.criterion && SHA.test(attempt?.revision || '') && attempt.revision !== item.base_revision && after.revision === attempt.revision && after.result === 'pass');
  const proof = corrected ? assessEvidence({ owner: attempt.owner, risk: item.risk, scope: 'candidate', revision: attempt.revision,
    criteria: [item.criterion], checks: [after], review: attempt.review, result: attempt.result, approval: attempt.approval }) : null;
  return { detected: Boolean(detected), reproduced, corrected, proved: Boolean(proof?.decision === 'evidence_present'),
    missing: proof?.missing || ['reproduction_or_fix'] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--score') {
    const cases = JSON.parse(readFileSync(new URL('../tests/fixtures/fam-sdlc-historical.json', import.meta.url)));
    const item = cases.find(c => c.pr === Number(process.argv[3]));
    if (!item || !process.argv[4]) throw new Error('Provide historical PR number and attempt file');
    const attempt = JSON.parse(readFileSync(process.argv[4], 'utf8'));
    process.stdout.write(JSON.stringify({ mode: 'synthetic_only', authoritative: false, pr: item.pr, ...scoreHistoricalAttempt(item, attempt) }, null, 2) + '\n');
  } else {
    const task = JSON.parse(readFileSync(process.argv[2] || 0, 'utf8'));
    process.stdout.write(JSON.stringify({ mode: 'synthetic_only', authoritative: false, ...assessEvidence(task), durations_ms: stageDurations(task?.events) }, null, 2) + '\n');
  }
}
