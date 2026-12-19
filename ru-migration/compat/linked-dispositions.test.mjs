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
  assert.equal(plan.rows.length,4);
  assert.equal(prepareLinkedDispositions(results.slice(1),evidence).ok,false);
  results[0].receipts[0].disposition='restricted_archive';
  assert.equal(prepareLinkedDispositions(results,evidence).code,'LINKED_DISPOSITION_EVIDENCE_MISMATCH');
  evidence[0].payload_digest=hash(results[0]);
  assert.equal(prepareLinkedDispositions(results,evidence).ok,false);
});

function journal(){
  let state=[];
  const query=(snapshot,strings,...values)=>{
    const sql=strings.join('?');
    if(sql.includes('SELECT source_table,source_digest,row_count,decision_digest'))
      return [snapshot.filter(row=>row.run===values[0]).map(({run,...row})=>row)];
    if(sql.includes('INSERT INTO fam_linked_rehearsal_dispositions')){
      const [run,source_table,source_digest,row_count,decision_digest]=values;
      if(snapshot.some(row=>row.run===run&&row.source_table===source_table))throw Error('duplicate');
      snapshot.push({run,source_table,source_digest,row_count,decision_digest});return [[]];
    }
    throw Error('unexpected query');
  };
  const sql=(strings,...values)=>query(state,strings,...values);
  sql.begin=async callback=>{
    const snapshot=structuredClone(state);
    const result=await callback((strings,...values)=>query(snapshot,strings,...values));
    state=snapshot;return result;
  };
  return {sql,get state(){return state;},set state(value){state=value;}};
}
test('journal persists scoped receipts, rejects corruption and never repairs a partial journal',async()=>{
  const {results,evidence}=fixture(),plan=prepareLinkedDispositions(results,evidence),db=journal();
  const writer=createLinkedDispositionVerifier(db.sql,{runId:'synthetic-linked-test-journal'});
  assert.deepEqual(await writer.importBatch(plan),{ok:true,inserted:4,unchanged:0});
  assert.deepEqual(await writer.importBatch(plan),{ok:true,inserted:0,unchanged:4});
  assert.equal(db.state.length,4);
  assert.ok(db.state.every(row=>!JSON.stringify(row).includes(reviewer)));
  db.state[0].decision_digest='f'.repeat(64);
  assert.equal((await writer.importBatch(plan)).code,'LINKED_DISPOSITION_TARGET_CONFLICT');
  db.state.pop();
  assert.equal((await writer.importBatch(plan)).code,'LINKED_DISPOSITION_TARGET_CONFLICT');
  assert.equal(db.state.length,3);
  assert.throws(()=>createLinkedDispositionVerifier(db.sql,{runId:'production'}));
});
