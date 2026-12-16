import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuLegalPreflight, verifyRuLegalPreflight } from './fam-legal-agent-preflight.mjs';
import { buildLegalConsultation } from '../app/backend/services/fam-legal-consultation.mjs';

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

test('LEGAL adds conservative checks for auth and database failures before Qwen receives the task', () => {
  const auth = buildLegalConsultation({
    scope: 'FAM_RU', branch: 'codex/famru-auth-check', revision: 'd'.repeat(40),
    changedFiles: [], taskKey: 'audit_client_resilience', taskEventCode: 'auth_backend_failed',
  });
  assert.deepEqual(auth.risk_categories,
    ['access_control', 'external_processing', 'student_data_handling']);
  assert.equal(auth.evidence.task_event_code, 'auth_backend_failed');
  assert.equal(auth.source_verification.status, 'not_performed');
  assert.equal(auth.legal_opinion, false);
  assert.ok(auth.qwen_guidance.qa_acceptance_checks.some(check => check.includes('рол')));
  assert.match(auth.risk_options.find(option => option.category === 'student_data_handling').qa_acceptance_check,
    /пользовательских данных/);
  assert.ok(auth.risk_options.every(option => option.signal_status === 'allowlisted_task_scope_signal'
    || option.signal_status === 'allowlisted_task_event_signal'));

  const database = buildLegalConsultation({
    scope: 'FAM_RU', branch: 'codex/famru-database-check', revision: 'e'.repeat(40),
    changedFiles: [], taskKey: 'audit_client_resilience', taskEventCode: 'database_request_failed',
  });
  assert.deepEqual(database.risk_categories,
    ['access_control', 'database_change', 'external_processing', 'student_data_handling']);
});

test('LEGAL rejects unknown task event codes instead of treating them as low risk', () => {
  assert.throws(() => buildLegalConsultation({
    scope: 'FAM_RU', branch: 'codex/famru-unknown-signal', revision: 'f'.repeat(40),
    changedFiles: [], taskKey: 'audit_client_resilience', taskEventCode: 'unknown_event',
  }));
});

test('LEGAL classifies account-deletion routes as personal-data and access-control changes', () => {
  const guidance = buildLegalConsultation({
    scope: 'FAM_RU',
    branch: 'codex/fam-ru-synthetic-account-rehearsal-20261124',
    revision: 'b'.repeat(40),
    changedFiles: ['ru-migration/app/backend/services/account-deletion-api.mjs'],
  });
  assert.deepEqual(guidance.risk_categories, ['access_control', 'student_data_handling']);
  assert.equal(guidance.status, 'advisory_review_pending');
  assert.equal(guidance.scope_assessments.length, 1);
  assert.equal(guidance.scope_assessments[0].scope, 'FAM_RU');
  assert.equal(guidance.scope_assessments[0].release_gate, 'review_required_for_affected_scope');
  assert.throws(() => buildLegalConsultation({
    scope: 'FAM_CURRENT',
    branch: 'codex/fam-ru-synthetic-account-rehearsal-20261124',
    revision: 'b'.repeat(40),
    changedFiles: ['ru-migration/app/backend/services/account-deletion-api.mjs'],
  }), /conflicts with the declared product scope/);
});

test('LEGAL classifies content migration and source export paths as student-data handling', () => {
  const guidance = path => buildLegalConsultation({
    scope: 'FAM_RU', branch: 'codex/famru-source-data-review', revision: '9'.repeat(40), changedFiles: [path],
  });
  for (const path of ['ru-migration/compat/listing-source-export.mjs',
    'ru-migration/compat/idea-source-export.mjs',
    'ru-migration/compat/favorite-source-export.mjs',
    'ru-migration/compat/message-source-export.mjs',
    'ru-migration/compat/feedback-source-export.mjs',
    'ru-migration/compat/event-registration-source-export.mjs',
    'ru-migration/compat/school-pulse-source-export.mjs',
    'ru-migration/compat/school-role-request-source-export.mjs',
    'ru-migration/compat/submission-quota-source-export.mjs',
    'ru-migration/compat/account-deletion-request-source-export.mjs',
    'ru-migration/compat/suspension-source-export.mjs',
    'ru-migration/compat/legacy-profile-source-export.mjs',
    'ru-migration/compat/legacy-profile-avatar-media.mjs',
    'ru-migration/compat/profile-avatar-ydb-import.mjs',
    'ru-migration/compat/integration-synthetic-avatar-restore.mjs',
    'ru-migration/app/backend/auth/yandex-id.mjs',
    'ru-migration/app/backend/auth/yandex-link-proof.mjs',
    'ru-migration/app/backend/services/legacy-account-link.mjs',
    'ru-migration/compat/public-events-source-export.mjs',
    'ru-migration/compat/event-registration-migration.mjs',
    'ru-migration/app/backend/media/listing-image-export.mjs']) {
    const result = guidance(path);
    assert.ok(result.risk_categories.includes('student_data_handling'), path);
    assert.ok(result.human_review_required, path);
    assert.equal(result.release_authority, false, path);
  }
  assert.deepEqual(guidance('ru-migration/compat/listing-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/idea-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/favorite-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/message-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/feedback-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/event-registration-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/school-pulse-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/legacy-profile-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/legacy-profile-avatar-media.mjs').risk_categories,
    ['external_processing', 'file_and_media_handling', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/profile-avatar-ydb-import.mjs').risk_categories,
    ['database_change', 'file_and_media_handling', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/submission-quota-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/account-deletion-request-source-export.mjs').risk_categories,
    ['access_control', 'external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/suspension-source-export.mjs').risk_categories,
    ['access_control', 'external_processing', 'student_data_handling']);
  for(const path of ['ru-migration/app/backend/auth/yandex-id.mjs','ru-migration/app/backend/auth/yandex-link-proof.mjs',
    'ru-migration/app/backend/services/legacy-account-link.mjs']){
    const categories=guidance(path).risk_categories;
    assert.ok(categories.includes('student_data_handling'),path);
    assert.ok(categories.includes('external_processing'),path);
  }
  assert.deepEqual(guidance('ru-migration/compat/public-events-source-export.mjs').risk_categories,
    ['external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/school-role-request-source-export.mjs').risk_categories,
    ['access_control', 'external_processing', 'student_data_handling']);
  assert.deepEqual(guidance('ru-migration/compat/message-ydb-import.mjs').risk_categories,
    ['database_change', 'student_data_handling']);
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
