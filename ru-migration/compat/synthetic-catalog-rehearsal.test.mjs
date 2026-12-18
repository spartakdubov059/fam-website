import test from 'node:test';
import assert from 'node:assert/strict';
import { rehearseSyntheticCatalogMigration } from './synthetic-catalog-rehearsal.mjs';

test('catalog rehearsal refuses unscoped exports before touching the database', async () => {
  let touched = false;
  const sql = () => { touched = true; throw Error('unexpected database access'); };
  const result = await rehearseSyntheticCatalogMigration({ batch: { exports: [] }, sql });
  assert.equal(result.code, 'CATALOG_SCOPE_REQUIRED');
  assert.equal(result.live_cutover_authorized, false);
  assert.equal(touched, false);
});

test('catalog backup refuses partial plans before accessing the database', async () => {
  const { backupSyntheticCatalogMigration } = await import('./synthetic-catalog-rehearsal.mjs');
  let touched = false;
  const result = await backupSyntheticCatalogMigration({ plans: Array(16).fill({}),
    sql: () => { touched = true; } });
  assert.equal(result.code, 'CATALOG_BACKUP_COVERAGE_REQUIRED');
  assert.equal(touched, false);
});
