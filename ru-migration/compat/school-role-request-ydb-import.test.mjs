import test from 'node:test';
import assert from 'node:assert/strict';
import {createSchoolRoleRequestYdbImporter} from './school-role-request-ydb-import.mjs';

const uuid=n=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const plan=n=>({ok:true,code:'SCHOOL_ROLE_REQUEST_MAPPING_READY',live_import_authorized:false,
  source_request_count:n,requests:[],history:Array.from({length:n},(_,i)=>({
    event_id:uuid(i+1),request_id:uuid(i+1),school_id:'synthetic-school',actor_id:uuid(999999),
    requested_role:'council_member',action:'submitted',status:'pending',review_note:null,created_at:'2026-11-20T10:00:00Z'
  }))});
function database(){
  const state={events:new Set(),transactions:0,failAt:Infinity};
  const sql=()=>{throw Error('outside transaction')};
  sql.begin=async callback=>{
    state.transactions++;
    if(state.transactions===state.failAt)throw Error('synthetic interruption');
    const events=new Set(state.events);
    const tx=async(strings,...values)=>{
      const query=strings.join('?');
      if(query.includes('SELECT user_id FROM fam_user_profiles'))return [[{user_id:values[0]}]];
      if(query.includes('SELECT event_id FROM fam_school_role_request_audit'))return [events.has(values[0])?[{event_id:values[0]}]:[]];
      if(query.includes('INSERT INTO fam_school_role_request_audit')){events.add(values[0]);return [[]];}
      if(query.includes('FROM fam_school_role_request_audit'))return [[{exact_request:true}]];
      throw Error('unexpected query');
    };
    const result=await callback(tx);state.events=events;return result;
  };
  return {sql,state};
}
test('interruption commits only complete chunks and replay completes without duplicates',async()=>{
  const {sql,state}=database();state.failAt=2;
  const importer=createSchoolRoleRequestYdbImporter(sql);
  const first=await importer.importBatch(plan(501));
  assert.equal(first.ok,false);assert.equal(first.completed_source_requests,250);assert.equal(state.events.size,250);
  const replay=await importer.importBatch(plan(501));
  assert.equal(replay.ok,true);assert.equal(replay.history_unchanged,250);assert.equal(replay.history_inserted,251);
  assert.equal(state.events.size,501);
});
test('invalid later records are rejected before any transaction',async()=>{
  const {sql,state}=database();const input=plan(501);input.history[500].event_id=input.history[0].event_id;
  assert.equal((await createSchoolRoleRequestYdbImporter(sql).importBatch(input)).ok,false);
  assert.equal(state.transactions,0);
});
test('unsafe chunk sizes are rejected',()=>{
  const {sql}=database();assert.throws(()=>createSchoolRoleRequestYdbImporter(sql,{batchSize:251}),RangeError);
});
