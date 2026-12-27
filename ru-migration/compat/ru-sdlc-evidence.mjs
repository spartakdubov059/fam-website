import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Adapted from scripts/fam-sdlc-evidence.mjs at main 52f7b3fe. Inputs must be resolved
// by a trusted caller. This tool cannot authenticate references or approve work.
// CLI: node ru-migration/compat/ru-sdlc-evidence.mjs [task.json]
//      node ru-migration/compat/ru-sdlc-evidence.mjs --score [attempt.json]
// Both commands read stdin when no file is supplied.
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0;
const stages = ['requested', 'planned', 'built', 'tested', 'reviewed', 'approved', 'released', 'fixed'];

export function assessRuEvidence(task) {
  const missing = [];
  const require = (condition, name) => { if (!condition) missing.push(name); };
  require(text(task?.owner), 'owner');
  require(['experiment', 'standard', 'critical'].includes(task?.risk), 'risk');
  require(['experiment', 'candidate', 'released'].includes(task?.scope), 'scope');
  require(sha(task?.revision), 'revision');
  const criteria = Array.isArray(task?.criteria) ? task.criteria : [];
  require(criteria.length > 0 && criteria.every(text) && new Set(criteria).size === criteria.length, 'criteria');
  const matches = item => Boolean(item && sha(task?.revision) && item.revision === task.revision && text(item.reference));
  const checks = Array.isArray(task?.checks) ? task.checks : [];
  for (const criterion of criteria) {
    const relevant = checks.filter(check => check?.criterion === criterion);
    require(relevant.length === 1 && matches(relevant[0]) && relevant[0].result === 'pass', 'check:' + criterion);
  }
  const review = task?.review;
  require(matches(review) && review.result === 'pass' && text(review.reviewer) && review.reviewer !== task?.owner, 'independent_review');
  if (task?.risk === 'critical' || task?.scope === 'released') {
    const approval = task?.approval;
    require(matches(approval) && approval.result === 'approved' && approval.role === 'owner'
      && text(approval.approver) && approval.approver !== task?.owner, 'owner_approval');
  }
  const result = task?.result;
  require(matches(result) && result.result === 'verified' && text(result.verifier)
    && result.verifier !== task?.owner && result.scope === task?.scope, 'verified_result');
  return { decision: missing.length ? 'evidence_missing' : 'evidence_present', missing,
    release_authorized: false };
}

export function ruStageDurations(events = {}) {
  const durations = {};
  for (let i = 1; i < stages.length; i++) {
    const a = Date.parse(events?.[stages[i - 1]] || '');
    const b = Date.parse(events?.[stages[i]] || '');
    durations[stages[i - 1] + '_to_' + stages[i]] =
      Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
  }
  return durations;
}

export function scoreRuHistoricalAttempt(item, attempt) {
  const matches = (entry, revision) => Boolean(entry && text(entry.reference)
    && entry.criterion === item?.criterion && entry.revision === revision);
  const detected = Boolean(sha(item?.base_revision) && text(item?.criterion) && matches(attempt?.finding, item.base_revision));
  const reproduced = Boolean(detected && matches(attempt?.before, item.base_revision) && attempt.before.result === 'fail');
  const corrected = Boolean(reproduced && sha(attempt?.revision) && attempt.revision !== item.base_revision
    && matches(attempt.after, attempt.revision) && attempt.after.result === 'pass');
  const proof = corrected ? assessRuEvidence({ owner: attempt.owner, risk: item.risk, scope: 'candidate',
    revision: attempt.revision, criteria: [item.criterion], checks: [attempt.after],
    review: attempt.review, approval: attempt.approval, result: attempt.result }) : null;
  return { detected, reproduced, corrected, proved: proof?.decision === 'evidence_present',
    missing: proof?.missing ?? ['reproduction_or_fix'], release_authorized: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv[2] === '--score') {
      const { item, attempt } = JSON.parse(readFileSync(process.argv[3] || 0, 'utf8'));
      console.log(JSON.stringify({ mode: 'advisory_unverified', ...scoreRuHistoricalAttempt(item, attempt) }, null, 2));
    } else {
      const task = JSON.parse(readFileSync(process.argv[2] || 0, 'utf8'));
      console.log(JSON.stringify({ mode: 'advisory_unverified', ...assessRuEvidence(task),
        durations_ms: ruStageDurations(task?.events) }, null, 2));
    }
  } catch { console.error('INVALID_EVIDENCE_INPUT'); process.exitCode = 2; }
}
