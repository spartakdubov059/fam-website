import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {MIGRATION_SOURCE_CATALOG} from './coordinated-migration-catalog.mjs';
import {prepareLinkedDispositions,createLinkedDispositionVerifier} from './linked-dispositions.mjs';

const reviewer='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
const digest='a'.repeat(64),hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fixture(){
  const results=[{ok:true,code:'SCHOOL_ACCOUNT_DISPOSITION_REVIEWED',source_table:'public.school_accounts',
    source_digest:digest,receipts:[{source_id:id,source_sha256:digest,reviewed_by:reviewer,
      disposition:'exclude',archive_receipt:null}],live_import_authorized:false},
    ...MIGRATION_SOURCE_CATALOG.filter(row=>row.state==='restart').map(row=>({ok:true,
      code:'RESTART_DISPOSITION_REVIEWED',source_table:row.table,source_digest:digest,row_count:1,
      disposition:'rebuild_without_replay',reviewed_by:reviewer,live_import_authorized:false}))];
  return {results,evidence:results.map(row=>({tables:[row.source_table],digest:row.source_digest,payload_digest:hash(row)}))};
}
test('all reviewed exclusions and rebuilds must be bound to source evidence',async()=>{
  const {results,evidence}=fixture();
  const plan=prepareLinkedDispositions(results,evidence);
  assert.equal(plan.ok,true);
  assert.deepEqual(await createLinkedDispositionVerifier().importBatch(plan),{ok:true,inserted:0,unchanged:4});
  assert.equal(prepareLinkedDispositions(results.slice(1),evidence).ok,false);
  results[0].receipts[0].disposition='restricted_archive';
  assert.equal(prepareLinkedDispositions(results,evidence).code,'LINKED_DISPOSITION_EVIDENCE_MISMATCH');
  evidence[0].payload_digest=hash(results[0]);
  assert.equal(prepareLinkedDispositions(results,evidence).ok,false);
});
