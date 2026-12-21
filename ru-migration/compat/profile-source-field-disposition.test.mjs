import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  SOURCE_PROFILE_AUTH_DISPOSITION,
  SOURCE_PROFILE_FIELD_DISPOSITION,
  validateSourceProfileFieldDisposition,
} from './profile-source-field-disposition.mjs';

const catalog = readFileSync(new URL('../VALIDATION_2026-12-03_LIVE_SOURCE_CATALOG.md', import.meta.url), 'utf8');

function cataloguedProfileFields() {
  const row = catalog.split('\n').find(line => line.startsWith('| public.profiles |'));
  assert.ok(row, 'catalog must contain the reviewed public.profiles row');
  const match = row.match(/^\|\s*public\.profiles\s*\|\s*[^|]*\|\s*[^|]*\|\s*([^|]*)\|/);
  assert.ok(match, 'catalog row must retain its source column list');
  return match[1].split(',').map(column => column.trim().split(/\s+/)[0]);
}

test('every catalogued public.profiles source field has an explicit migration disposition', () => {
  const fields = cataloguedProfileFields();
  assert.ok(Object.values(SOURCE_PROFILE_FIELD_DISPOSITION).every(value => typeof value === 'string' && value.length > 0));
  assert.deepEqual(validateSourceProfileFieldDisposition(fields), {
    ok: true, code: 'SOURCE_PROFILE_FIELDS_CLASSIFIED', count: 14,
  });
});

test('new or duplicate source columns fail closed until their disposition is reviewed', () => {
  const fields = cataloguedProfileFields();
  assert.equal(validateSourceProfileFieldDisposition([...fields, 'new_sensitive_field']).code,
    'UNCLASSIFIED_SOURCE_PROFILE_FIELD');
  assert.equal(validateSourceProfileFieldDisposition([...fields, fields[0]]).code,
    'INVALID_SOURCE_PROFILE_FIELDS');
  assert.equal(validateSourceProfileFieldDisposition(fields.slice(1)).code,
    'SOURCE_PROFILE_FIELD_INVENTORY_MISMATCH');
});

test('auth activation state is sourced separately and never inferred from public.profiles', () => {
  assert.deepEqual(SOURCE_PROFILE_AUTH_DISPOSITION, {
    active: 'requires_separate_auth_users_status_source',
  });
  assert.equal(Object.hasOwn(SOURCE_PROFILE_FIELD_DISPOSITION, 'active'), false);
});
