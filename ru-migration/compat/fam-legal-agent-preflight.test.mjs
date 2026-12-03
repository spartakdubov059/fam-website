import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuLegalPreflight, verifyRuLegalPreflight } from './fam-legal-agent-preflight.mjs';
import { buildLegalConsultation } from '../../scripts/fam-legal-consultation.mjs';

const request = overrides => ({
  scope: 'FAM_RU',
  branch: 'codex/fam-ru-synthetic',
  revision: 'a'.repeat(40),
  changedFiles: [],
  taskKey: 'audit_agent_infrastructure',
  ...overrides,
});

test('FAM RU LEGAL preflight is advisory, exact-branch bound and never claims release authority', () => {
  const receipt = createRuLegalPreflight(request());
  assert.equal(receipt.ok, true);
  assert.equal(receipt.guidance.scope, 'FAM_RU');
  assert.equal(receipt.guidance.branch, request().branch);
  assert.equal(receipt.guidance.revision, request().revision);
  assert.equal(receipt.guidance.status, 'advisory_review_pending');
  assert.equal(receipt.guidance.source_verification.status, 'not_performed');
  assert.equal(receipt.guidance.legal_opinion, false);
  assert.equal(receipt.guidance.release_authority, false);
  assert.equal(verifyRuLegalPreflight(receipt).ok, true);

  assert.equal(verifyRuLegalPreflight({ ...receipt,
    request: { ...receipt.request, branch: 'other-branch' } }).code, 'LEGAL_PREFLIGHT_RECEIPT_MISMATCH');
  assert.equal(verifyRuLegalPreflight({ ...receipt,
    guidance: { ...receipt.guidance, release_authority: true } }).code, 'LEGAL_PREFLIGHT_RECEIPT_MISMATCH');
});

test('FAM RU LEGAL preflight rejects wrong scope, unsafe branch, and unknown request fields', () => {
  assert.equal(createRuLegalPreflight(request({ scope: 'FAM_CURRENT' })).code, 'LEGAL_SCOPE_MISMATCH');
  assert.equal(createRuLegalPreflight(request({ branch: '../main' })).code, 'LEGAL_PREFLIGHT_UNAVAILABLE');
  assert.equal(createRuLegalPreflight({ ...request(), personal_data: true }).code, 'INVALID_LEGAL_PREFLIGHT_REQUEST');
});

test('LEGAL classifies account suspension changes as data, access-control and database risks', () => {
  const input = {
    branch: 'codex/famru-suspension-schema',
    revision: 'a'.repeat(40),
    changedFiles: ['supabase/migrations/20261108215655_add_temporary_account_suspensions.sql'],
  };
  const ru = buildLegalConsultation({ ...input, scope: 'FAM_RU' });
  assert.deepEqual(ru.risk_categories, ['access_control', 'database_change', 'student_data_handling']);
  assert.equal(ru.status, 'advisory_review_pending');
  assert.equal(ru.source_verification.status, 'not_performed');
  for (const category of ru.risk_categories) {
    const option = ru.risk_options.find(item => item.category === category);
    assert.ok(option?.recommendation);
    assert.ok(option?.alternatives.length);
    assert.ok(option?.qa_acceptance_check);
  }

  const shared = buildLegalConsultation({ ...input, scope: 'SHARED' });
  assert.deepEqual(shared.version_scopes, ['FAM_CURRENT', 'FAM_RU']);
  assert.deepEqual(shared.scope_assessments.map(item => item.scope), ['FAM_CURRENT', 'FAM_RU']);
  assert.ok(shared.scope_assessments.every(item => item.status === 'human_review_pending'));

  const safeCurrent = buildLegalConsultation({
    ...input,
    scope: 'FAM_CURRENT',
    changedFiles: ['src/home.js'],
  });
  assert.deepEqual(safeCurrent.risk_categories, []);
  assert.equal(safeCurrent.status, 'no_trigger_detected_not_legal_approval');
  assert.equal(safeCurrent.scope_assessments[0].scope, 'FAM_CURRENT');
});

test('LEGAL classifies account-deletion routes as personal-data and access-control changes', () => {
  const guidance = buildLegalConsultation({
    scope: 'FAM_CURRENT',
    branch: 'codex/fam-ru-synthetic-account-rehearsal-20261124',
    revision: 'b'.repeat(40),
    changedFiles: ['ru-migration/app/backend/services/account-deletion-api.mjs'],
  });
  assert.deepEqual(guidance.risk_categories, ['access_control', 'student_data_handling']);
  assert.equal(guidance.status, 'advisory_review_pending');
  assert.equal(guidance.scope_assessments.length, 1);
  assert.equal(guidance.scope_assessments[0].scope, 'FAM_CURRENT');
  assert.equal(guidance.scope_assessments[0].release_gate, 'review_required_for_affected_scope');
});

test('LEGAL classifies account deletion migrations before schema or data changes', () => {
  const guidance = buildLegalConsultation({
    scope: 'FAM_RU',
    branch: 'codex/famru-account-deletion-migration',
    revision: 'c'.repeat(40),
    changedFiles: ['supabase/migrations/20261108194342_account_deletion_requests_and_cleanup.sql'],
  });
  assert.deepEqual(guidance.risk_categories, ['access_control', 'database_change', 'student_data_handling']);
  assert.equal(guidance.status, 'advisory_review_pending');
  assert.equal(guidance.legal_opinion, false);
  assert.equal(guidance.release_authority, false);
});
