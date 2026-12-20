import test from 'node:test';
import assert from 'node:assert/strict';
import { RU_MIGRATION_TABLES, prepareCompleteSyntheticBatchPlan } from './synthetic-batch-migration.mjs';
import { createSyntheticYdbBatchWriter } from './synthetic-ydb-batch-writer.mjs';

function fixture() {
  const tables = Object.fromEntries(RU_MIGRATION_TABLES.map(table => [table,
    table === 'fam_notification_reads' ? [{ id: 'synthetic-notification-read-1' }] : []]));
  const plan = prepareCompleteSyntheticBatchPlan({ snapshot_id: 'synthetic-manifest-repair', tables });
  assert.equal(plan.ok, true);
  const expectedTables = plan.table_counts.map(item => ({
    snapshot_id: plan.snapshot_id,
    table_name: item.table,
    row_count: item.count,
    batch_count: plan.batches.filter(batch => batch.table === item.table).length,
    plan_digest: plan.plan_digest,
  }));
  const missingTable = expectedTables.find(item => item.table_name === 'fam_favorites');
  const tableRows = expectedTables.filter(item => item !== missingTable);
  const batch = plan.batches[0];
  const receipts = [{
    snapshot_id: plan.snapshot_id,
    table_name: batch.table,
    batch_offset: batch.offset,
    row_count: batch.count,
    batch_digest: batch.digest,
  }];
  const planRows = [{
    plan_digest: plan.plan_digest,
    table_count: plan.table_count,
    batch_count: plan.batch_count,
  }];
  const tx = async (strings, ...values) => {
    const statement = strings.join('?');
    if (statement.includes('FROM fam_migration_rehearsal_plans')) return [[...planRows]];
    if (statement.includes('FROM fam_migration_rehearsal_plan_tables')) return [[...tableRows]];
    if (statement.includes('FROM fam_migration_rehearsal_batches')) return [[...receipts]];
    if (statement.includes('INSERT INTO fam_migration_rehearsal_plan_tables')) {
      tableRows.push({ snapshot_id: values[0], table_name: values[1], row_count: values[2],
        batch_count: values[3], plan_digest: values[4] });
      return [[]];
    }
    throw new Error(`unexpected synthetic SQL: ${statement}`);
  };
  const sql = Object.assign(tx, { begin: work => work(tx) });
  return { plan, writer: createSyntheticYdbBatchWriter({ sql }), batch, tableRows, planRows, receipts };
}

test('a lost manifest cannot rebind a run with committed checkpoints', async () => {
  const { plan, writer, tableRows, planRows, receipts } = fixture();
  tableRows.length = 0;
  planRows.length = 0;
  assert.equal(receipts.length, 1);
  assert.deepEqual(await writer.initializePlan({ plan, expectedPlanDigest: plan.plan_digest }),
    { ok: false, code: 'ORPHANED_STORED_CHECKPOINTS', live_cutover_authorized: false });
  assert.equal(tableRows.length, 0);
  assert.equal(planRows.length, 0);
  assert.equal(receipts.length, 1);
});

test('manifest repair refuses to proceed when a committed target batch no longer matches', async () => {
  const { plan, writer, batch, tableRows } = fixture();
  const verifyCommittedBatch = async (_tx, receipt) => receipt.table === batch.table
    && receipt.offset === batch.offset && receipt.count === batch.count && receipt.digest === batch.digest
    && false;
  assert.deepEqual(await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest, verifyCommittedBatch }),
    { ok: false, code: 'COMMITTED_PREFIX_TARGET_MISMATCH', live_cutover_authorized: false });
  assert.equal(tableRows.some(row => row.table_name === 'fam_favorites'), false,
    'failed verification cannot recreate any missing manifest row');
});

test('manifest repair restores only missing metadata after the committed prefix is verified', async () => {
  const { plan, writer, batch, tableRows } = fixture();
  const verifyCommittedBatch = async (_tx, receipt) => receipt.table === batch.table
    && receipt.offset === batch.offset && receipt.count === batch.count && receipt.digest === batch.digest;
  assert.deepEqual(await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest, verifyCommittedBatch }),
    { ok: true, code: 'SYNTHETIC_PLAN_MANIFEST_REPAIRED', repaired: 1, live_cutover_authorized: false });
  assert.equal(tableRows.length, RU_MIGRATION_TABLES.length);
  assert.equal(tableRows.filter(row => row.table_name === 'fam_favorites').length, 1);
});

test('manifest repair requires an independent committed-batch verifier', async () => {
  const { plan, writer, tableRows } = fixture();
  assert.deepEqual(await writer.repairPlanManifest({ plan, expectedPlanDigest: plan.plan_digest }),
    { ok: false, code: 'INVALID_BATCH_PLAN', live_cutover_authorized: false });
  assert.equal(tableRows.some(row => row.table_name === 'fam_favorites'), false);
});
