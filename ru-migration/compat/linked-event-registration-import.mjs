import { createHash } from 'node:crypto';
import { createEventRegistrationYdbImporter } from './event-registration-ydb-import.mjs';
import { importSyntheticEventBatches } from './synthetic-event-batches.mjs';
import { syntheticEventRollbackDigest } from './synthetic-event-registration-rollback.mjs';

export const linkedEventBatchRunId = runId => 'synthetic-rollback-events-' +
  createHash('sha256').update(JSON.stringify([runId,'event_registrations'])).digest('hex');

// The linked rehearsal uses the same durable batch journal on restart. A
// read-only checkpoint replay cannot create or repair a missing journal.
export function createLinkedEventRegistrationImporter(sql,{runId}) {
  const importer=createEventRegistrationYdbImporter(sql);
  return {async importBatch({occupancy,...registration}) {
    if(registration.rows.length<=500&&occupancy.rows.length<=100)
      return importer.importBatch(registration,occupancy);
    const batchRun=linkedEventBatchRunId(runId);
    const existing=(await sql`SELECT state FROM fam_synthetic_rollback_journal WHERE run_id=${batchRun} LIMIT 2;`)[0];
    if(!Array.isArray(existing)||existing.length>1)return {ok:false,code:'LINKED_EVENT_JOURNAL_AMBIGUOUS'};
    const result=await importSyntheticEventBatches({sql,runId:batchRun,registration,occupancy,
      expectedDigest:syntheticEventRollbackDigest(registration,occupancy)});
    if(!result.ok)return result;
    return existing.length?{...result,inserted:0,unchanged:registration.rows.length}:result;
  }};
}
