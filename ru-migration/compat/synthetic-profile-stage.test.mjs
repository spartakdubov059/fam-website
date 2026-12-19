import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareSyntheticProfileBatch } from './synthetic-profile-stage-ydb.mjs';

const profile = overrides => ({
  id: 'edededed-eded-4ded-8ded-edededed0001',
  school_id: 'lyceum_3',
  role: 'student',
  active: true,
  first_name: 'Synthetic',
  last_name: 'Migration',
  class_name: '7А',
  city: null,
  avatar_url: null,
  person_type: 'student',
  staff_position: null,
  staff_verification_status: 'not_required',
  ...overrides,
});

test('synthetic profile batch refuses an old avatar URL until media is reconciled', () => {
  const result = prepareSyntheticProfileBatch([
    profile({ avatar_url: 'https://legacy.invalid/private/synthetic-object' }),
  ]);
  assert.deepEqual(result, { ok: false, code: 'AVATAR_RECONCILIATION_REQUIRED' });
});

test('synthetic profile batch keeps the original UUID and preserves an explicitly reconciled empty avatar', () => {
  const result = prepareSyntheticProfileBatch([profile({ avatar_url: '' })]);
  assert.equal(result.ok, true);
  assert.equal(result.profiles[0].user_id, 'edededed-eded-4ded-8ded-edededed0001');
  assert.equal(result.profiles[0].avatar_url, '');
});

test('synthetic profile batch rejects the whole batch when any avatar still needs reconciliation', () => {
  const result = prepareSyntheticProfileBatch([
    profile(),
    profile({
      id: 'edededed-eded-4ded-8ded-edededed0002',
      avatar_url: 'https://legacy.invalid/private/unreconciled',
    }),
  ]);
  assert.deepEqual(result, { ok: false, code: 'AVATAR_RECONCILIATION_REQUIRED' });
});
