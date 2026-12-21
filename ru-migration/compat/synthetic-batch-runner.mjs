import { prepareCompleteSyntheticBatchPlan, verifySyntheticBatchRecovery } from './synthetic-batch-migration.mjs';

const fail = (code, progress = {}) => ({ ok: false, code, ...progress, live_cutover_authorized: false });

// Runs only placeholder-ID rehearsals. Each nonempty table needs an explicit
// transactional adapter. The writer owns durable checkpoints and prefix checks.
export async function runSyntheticBatchRehearsal({ snapshot, plan, expectedPlanDigest, writer, adapters } = {}) {
  if (!verifySyntheticBatchRecovery(plan, [], -1, expectedPlanDigest).ok
      || typeof writer?.initializePlan !== 'function' || typeof writer?.commitBatch !== 'function'
      || !adapters || typeof adapters !== 'object' || Array.isArray(adapters)) return fail('INVALID_RUNNER_INPUT');
  const rebuilt = prepareCompleteSyntheticBatchPlan(snapshot, { batchSize: plan.batch_size });
  if (!rebuilt.ok || rebuilt.plan_digest !== expectedPlanDigest) return fail('SOURCE_PLAN_MISMATCH');
  const handlers = new Map();
  const source = new Map();
  for (const { table, count } of rebuilt.table_counts) {
    source.set(table, Object.freeze(snapshot.tables[table].map(({ id }) => Object.freeze({ id }))));
    if (!count) continue;
    const adapter = Object.hasOwn(adapters, table) && adapters[table];
    if (!adapter || typeof adapter.writeRows !== 'function' || typeof adapter.verifyRows !== 'function') {
      return fail('MISSING_TABLE_ADAPTER', { table });
    }
    handlers.set(table, { writeRows: adapter.writeRows.bind(adapter), verifyRows: adapter.verifyRows.bind(adapter) });
  }
  const batches = new Map(rebuilt.batches.map(batch => [JSON.stringify([batch.table, batch.offset]), batch]));
  const batchRows = batch => source.get(batch.table).slice(batch.offset, batch.offset + batch.count);
  const verifyCommittedBatch = async (tx, receipt) => {
    const batch = batches.get(JSON.stringify([receipt.table, receipt.offset]));
    if (!batch || batch.count !== receipt.count || batch.digest !== receipt.digest) return false;
    return await handlers.get(batch.table).verifyRows(tx, batchRows(batch)) === true;
  };
  let committed = 0, replayed = 0;
  try {
    const bound = await writer.initializePlan({ plan: rebuilt, expectedPlanDigest });
    if (!bound.ok) return fail(bound.code, { committed, replayed });
    for (const batch of rebuilt.batches) {
      const adapter = handlers.get(batch.table);
      const result = await writer.commitBatch({
        plan: rebuilt, expectedPlanDigest, table: batch.table, offset: batch.offset,
        batchRows: batchRows(batch), writeRows: adapter.writeRows, verifyRows: adapter.verifyRows, verifyCommittedBatch,
      });
      if (!result.ok) return fail(result.code, { committed, replayed, table: batch.table, offset: batch.offset });
      if (result.code === 'SYNTHETIC_BATCH_COMMITTED') committed++;
      else if (result.code === 'SYNTHETIC_BATCH_REPLAY_VERIFIED') replayed++;
      else return fail('UNEXPECTED_WRITER_RESULT', { committed, replayed });
    }
    return { ok: true, code: 'SYNTHETIC_REHEARSAL_COMPLETE', committed, replayed,
      tables: rebuilt.table_count, live_cutover_authorized: false };
  } catch {
    // Do not expose driver errors or source content. Restart from durable receipts.
    return fail('SYNTHETIC_REHEARSAL_INTERRUPTED', { committed, replayed });
  }
}
