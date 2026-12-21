import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountDeletionRequestYdbImporter} from './account-deletion-request-ydb-import.mjs';

const uuid=n=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const plan=n=>({ok:true,code:'DELETION_REQUEST_MAPPING_READY',live_import_authorized:false,open:[],
  rows:Array.from({length:n},(_,i)=>({request_id:uuid(i+1),school_id:'synthetic-school',requester_id:null,target_id:null,
    target_role:'student',reason_code:'other',reason:'Synthetic historical request',status:'cancelled',
    reviewed_by:null,reviewed_at:null,review_note:null,created_at:'2026-11-20T10:00:00Z'}))});
function database(){
  const state={ids:new Set(),transactions:0,failAt:Infinity};
  const sql=()=>{throw Error('outside transaction')};
  sql.begin=async fn=>{
    if(++state.transactions===state.failAt)throw Error('synthetic interruption');
    const ids=new Set(state.ids);
    const tx=async(strings,...values)=>{
      const query=strings.join('?');
      if(query.includes('AS exact_school'))return [[{exact:true}]];
      if(query.includes('SELECT request_id FROM fam_account_deletion_requests'))
        return [ids.has(values[0])?[{request_id:values[0]}]:[]];
      if(query.includes('INSERT INTO fam_account_deletion_requests')){ids.add(values[0]);return [[]];}
      throw Error('unexpected query');
    };
    const result=await fn(tx);state.ids=ids;return result;
  };
  return {sql,state};
}
test('interrupted deletion history resumes from committed chunks without duplicate writes',async()=>{
  const {sql,state}=database();state.failAt=2;
  const importer=createAccountDeletionRequestYdbImporter(sql);
  const first=await importer.importBatch(plan(501));
  assert.equal(first.ok,false);assert.equal(first.completed_requests,250);assert.equal(state.ids.size,250);
  const replay=await importer.importBatch(plan(501));
  assert.equal(replay.ok,true);assert.equal(replay.unchanged,250);assert.equal(replay.inserted,251);
  assert.equal(state.ids.size,501);
});
test('invalid later rows fail before any transaction',async()=>{
  const {sql,state}=database(),input=plan(501);input.rows[500].request_id=input.rows[0].request_id;
  assert.equal((await createAccountDeletionRequestYdbImporter(sql).importBatch(input)).ok,false);
  assert.equal(state.transactions,0);
});
test('oversized target history fails before writes',async()=>{
  const {sql,state}=database(),input=plan(501);
  for(const row of input.rows)row.target_id=uuid(999999);
  assert.equal((await createAccountDeletionRequestYdbImporter(sql).importBatch(input)).code,'DELETION_REQUEST_TARGET_HISTORY_TOO_LARGE');
  assert.equal(state.transactions,0);
});
