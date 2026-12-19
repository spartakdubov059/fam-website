import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLegalConsultation } from '../app/backend/services/fam-legal-consultation.mjs';

const request = scope => ({
  scope,
  branch: 'codex/fam-ru-legal-scope-tests',
  revision: 'a'.repeat(40),
  changedFiles: [],
});

test('a safe current-site change does not inherit the Russian migration gate', () => {
  const result = buildLegalConsultation(request('FAM_CURRENT'));
  assert.equal(result.scope, 'FAM_CURRENT');
  assert.equal(result.status, 'no_trigger_detected_not_legal_approval');
  assert.equal(result.human_review_required, false);
  assert.deepEqual(result.scope_assessments, [{
    scope: 'FAM_CURRENT',
    status: 'not_assessed',
    applicable_criteria: null,
    verified_criteria: 0,
    readiness_percent: null,
    release_gate: 'no_path_trigger_detected_not_approval',
  }]);
  assert.equal(result.legal_opinion, false);
  assert.equal(result.release_authority, false);
});

test('an otherwise safe FAM RU change remains scoped to its own pending migration evidence', () => {
  const result = buildLegalConsultation(request('FAM_RU'));
  assert.equal(result.scope, 'FAM_RU');
  assert.equal(result.status, 'advisory_review_pending');
  assert.equal(result.human_review_required, true);
  assert.equal(result.scope_assessments.length, 1);
  assert.equal(result.scope_assessments[0].release_gate, 'migration_evidence_pending_for_ru_only');
  assert.equal(result.source_verification.status, 'not_performed');
  assert.equal(result.legal_opinion, false);
  assert.equal(result.release_authority, false);
});

test('a shared profile change creates separate pending assessments for each affected version', () => {
  const result = buildLegalConsultation({ ...request('SHARED'), changedFiles: ['src/profile/settings.ts'] });
  assert.deepEqual(result.version_scopes, ['FAM_CURRENT', 'FAM_RU']);
  assert.deepEqual(result.scope_assessments.map(item => item.scope), ['FAM_CURRENT', 'FAM_RU']);
  assert.ok(result.scope_assessments.every(item => item.status === 'human_review_pending'));
  assert.ok(result.risk_categories.includes('student_data_handling'));
  assert.equal(result.scope_assessments.find(item => item.scope === 'FAM_RU').release_gate,
    'review_required_for_affected_scope');
  assert.equal(result.source_verification.status, 'not_performed');
  assert.equal(result.qwen_guidance.human_decision_required_before_release, true);
});

test('declared product scope cannot contradict unmistakably product-specific changed files', () => {
  const migrationFile = 'ru-migration/app/backend/services/legacy-account-link.mjs';
  const currentFile = 'supabase/functions/account-deletion/index.ts';
  assert.throws(() => buildLegalConsultation({
    ...request('FAM_CURRENT'), changedFiles: [migrationFile],
  }), /conflicts with the declared product scope/);
  assert.throws(() => buildLegalConsultation({
    ...request('FAM_CURRENT'), changedFiles: ['RU-MIGRATION/app/backend/server.mjs'],
  }), /conflicts with the declared product scope/);
  assert.throws(() => buildLegalConsultation({
    ...request('FAM_CURRENT'), changedFiles: ['ru-migration\\app\\backend\\server.mjs'],
  }), /Invalid changed-file evidence/);
  assert.throws(() => buildLegalConsultation({
    ...request('FAM_RU'), changedFiles: [currentFile],
  }), /conflicts with the declared product scope/);
  const shared = buildLegalConsultation({
    ...request('SHARED'), changedFiles: [migrationFile, currentFile],
  });
  assert.deepEqual(shared.version_scopes, ['FAM_CURRENT', 'FAM_RU']);
  assert.ok(shared.scope_assessments.every(item => item.status === 'human_review_pending'));
});

test('unknown scope and unknown task events fail closed instead of receiving broad legal guidance', () => {
  assert.throws(() => buildLegalConsultation(request('UNKNOWN')), /explicit product scope/);
  assert.throws(() => buildLegalConsultation({ ...request('FAM_RU'), taskEventCode: 'arbitrary text' }),
    /allowlisted task event code/);
});
