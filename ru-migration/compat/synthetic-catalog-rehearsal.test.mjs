import test from 'node:test';
import assert from 'node:assert/strict';
import { rehearseSyntheticCatalogMigration, rehearseAtomicSyntheticCatalogMigration, rehearseAndRollbackAtomicSyntheticCatalogMigration } from './synthetic-catalog-rehearsal.mjs';

test('atomic catalog rejects invalid inputs before opening a transaction', async () => {
  const sql = () => { throw Error('unexpected query'); };
  sql.begin = () => { throw Error('unexpected transaction'); };
  const mediaStore = { get() {} };
  assert.equal((await rehearseAtomicSyntheticCatalogMigration({ sql, mediaStore, runId: 'live' })).code,
    'INVALID_ATOMIC_CATALOG_INPUT');
  const result = await rehearseAtomicSyntheticCatalogMigration({ sql, mediaStore,
    runId: 'synthetic-linked-test-1234', batch: { exports: [] } });
  assert.equal(result.ok, false);
  assert.equal(result.live_cutover_authorized, false);
});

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


test('verified rollback rejects incomplete catalog before opening a transaction', async () => {
  let touched = false;
  const sql = () => { touched = true; throw Error('unexpected query'); };
  sql.begin = () => { touched = true; throw Error('unexpected transaction'); };
  const result = await rehearseAndRollbackAtomicSyntheticCatalogMigration({ sql, mediaStore: { get() {} },
    runId: 'synthetic-linked-test-1234', batch: { exports: [] } });
  assert.equal(result.ok, false);
  assert.equal(touched, false);
});
