import test from 'node:test';
import assert from 'node:assert/strict';
import { rehearseSyntheticCatalogMigration, rehearseAtomicSyntheticCatalogMigration, rehearseAndRollbackAtomicSyntheticCatalogMigration } from './synthetic-catalog-rehearsal.mjs';
import { SYNTHETIC_CATALOG_STEP_NAMES, SYNTHETIC_CATALOG_STEP_COUNT, syntheticCatalogPlan } from './synthetic-linked-rehearsal.mjs';

test('backup consumers resolve catalog plans by name and reject incomplete inventories', () => {
  const plans = SYNTHETIC_CATALOG_STEP_NAMES.map(name => ({ name }));
  for (const name of ['agent_event_archive', 'legacy_profiles', 'avatar_review_queue'])
    assert.equal(syntheticCatalogPlan(plans, name)?.name, name);
  assert.equal(syntheticCatalogPlan(plans.slice(1), 'legacy_profiles'), undefined);
  assert.equal(syntheticCatalogPlan(plans, 'unknown'), undefined);
});

test('atomic interruption names cover every catalog step and reject unknown steps', async () => {
  assert.equal(SYNTHETIC_CATALOG_STEP_NAMES.length, SYNTHETIC_CATALOG_STEP_COUNT);
  assert.equal(new Set(SYNTHETIC_CATALOG_STEP_NAMES).size, SYNTHETIC_CATALOG_STEP_COUNT);
  assert.ok(SYNTHETIC_CATALOG_STEP_NAMES.includes('messages'));
  let touched = false;
  const sql = () => { touched = true; };
  sql.begin = () => { touched = true; };
  const result = await rehearseAtomicSyntheticCatalogMigration({ sql, mediaStore: { get() {} },
    runId: 'synthetic-linked-test-1234', interruptAfter: 'unknown' });
  assert.equal(result.code, 'INVALID_ATOMIC_CATALOG_INPUT');
  assert.equal(touched, false);
});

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

test('restricted source accounts stop catalog backup before database access', async () => {
  const { backupSyntheticCatalogMigration } = await import('./synthetic-catalog-rehearsal.mjs');
  const plans = Array(SYNTHETIC_CATALOG_STEP_COUNT).fill(null);
  plans[19] = { stage_snapshots: [{
    profile: { id: '11111111-1111-4111-8111-111111111111', school_id: 'synthetic-school',
      role: 'student', first_name: null, last_name: null, class_name: null, city: null, avatar_url: null,
      person_type: 'student', staff_position: null, staff_verification_status: 'not_required' },
    authStatus: { deletedAt: null, bannedUntil: '2028-01-01T00:00:00Z', isAnonymous: false, checkedAt: 1800000000 }
  }] };
  let touched = false;
  const result = await backupSyntheticCatalogMigration({ plans, sql: () => { touched = true; } });
  assert.equal(result.code, 'CATALOG_RESTRICTED_ACCOUNTS_REQUIRE_REVIEW');
  assert.equal(touched, false);
});
