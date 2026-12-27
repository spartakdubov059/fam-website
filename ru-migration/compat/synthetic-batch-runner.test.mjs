import test from 'node:test';
import assert from 'node:assert/strict';
import { RU_MIGRATION_TABLES, prepareCompleteSyntheticBatchPlan } from './synthetic-batch-migration.mjs';
import { runSyntheticBatchRehearsal } from './synthetic-batch-runner.mjs';

function fixture() {
  const snapshot = { snapshot_id: 'synthetic-runner-test', tables: Object.fromEntries(
    RU_MIGRATION_TABLES.map(table => [table, table === 'fam_favorites'
      ? [{ id: 'synthetic-one' }, { id: 'synthetic-two' }, { id: 'synthetic-three' }] : []])) };
  const plan = prepareCompleteSyntheticBatchPlan(snapshot, { batchSize: 2 });
  const targets = new Set(), receipts = [];
  let interrupt = false;
  const adapter = {
    async writeRows(tx, rows) { for (const row of rows) targets.add(row.id); },
    async verifyRows(tx, rows) { return rows.every(row => targets.has(row.id)); },
  };
  const writer = {
    async initializePlan() { return { ok: true }; },
    async commitBatch({ table, offset, batchRows, writeRows, verifyRows, verifyCommittedBatch }) {
      for (const receipt of receipts) if (!await verifyCommittedBatch({}, receipt)) return { ok: false, code: 'PREFIX_MISMATCH' };
      if (receipts.some(r => r.table === table && r.offset === offset))
        return { ok: await verifyRows({}, batchRows), code: 'SYNTHETIC_BATCH_REPLAY_VERIFIED' };
      if (interrupt && offset === 2) throw new Error('simulated interruption');
      await writeRows({}, batchRows);
      assert.equal(await verifyRows({}, batchRows), true);
      receipts.push(plan.batches.find(b => b.table === table && b.offset === offset));
      return { ok: true, code: 'SYNTHETIC_BATCH_COMMITTED' };
    },
  };
  return { input: { snapshot, plan, expectedPlanDigest: plan.plan_digest, writer, adapters: { fam_favorites: adapter } },
    targets, receipts, interrupt: () => { interrupt = true; }, resume: () => { interrupt = false; } };
}

test('rejects missing adapters and changed sources before binding', async () => {
  const f = fixture();
  f.input.writer.initializePlan = async () => { throw new Error('must not bind'); };
  assert.equal((await runSyntheticBatchRehearsal({ ...f.input, adapters: {} })).code, 'MISSING_TABLE_ADAPTER');
  f.input.snapshot.tables.fam_favorites[0].id = 'synthetic-changed';
  assert.equal((await runSyntheticBatchRehearsal(f.input)).code, 'SOURCE_PLAN_MISMATCH');
  assert.equal(f.targets.size, 0);
});

test('resumes interrupted batches and detects changed committed targets', async () => {
  const f = fixture();
  f.interrupt();
  const stopped = await runSyntheticBatchRehearsal(f.input);
  assert.equal(stopped.code, 'SYNTHETIC_REHEARSAL_INTERRUPTED');
  assert.equal(stopped.committed, 1);
  f.resume();
  const resumed = await runSyntheticBatchRehearsal(f.input);
  assert.deepEqual([resumed.committed, resumed.replayed, f.targets.size], [1, 1, 3]);
  f.targets.delete('synthetic-one');
  assert.equal((await runSyntheticBatchRehearsal(f.input)).code, 'PREFIX_MISMATCH');
});
