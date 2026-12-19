import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacyAccountDeletionRequests} from './account-deletion-request-migration.mjs';
import {createAccountDeletionRequestYdbImporter} from './account-deletion-request-ydb-import.mjs';

const requester='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const reviewer='cccccccc-cccc-4ccc-8ccc-cccccccccccc',pendingId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const closedId='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',school='synthetic-deletion-school';
const profiles=[requester,target,reviewer].map(user_id=>({user_id,school_id:school}));
const source=()=>[
  {id:pendingId,school_id:school,requester_id:requester,target_id:target,target_role:'student',reason_code:'other',reason:'Synthetic reason with enough detail',status:'pending',reviewer_id:null,reviewed_at:null,review_note:null,created_at:'2026-11-20T10:00:00.123456Z'},
  {id:closedId,school_id:school,requester_id:reviewer,target_id:requester,target_role:'council_member',reason_code:'spam',reason:'Synthetic closed reason with enough detail',status:'rejected',reviewer_id:reviewer,reviewed_at:'2026-11-20T11:00:00Z',review_note:'Synthetic review',created_at:'2026-11-19T10:00:00Z'},
];

test('deletion mapper preserves request and review fields and derives only pending lock',()=>{
  const mapped=mapLegacyAccountDeletionRequests(source(),{profiles});
  assert.equal(mapped.ok,true);assert.equal(mapped.rows.length,2);assert.deepEqual(mapped.open,[{target_id:target,request_id:pendingId,school_id:school,created_at:'2026-11-20T10:00:00.123456Z'}]);
  const closed=mapped.rows.find(row=>row.request_id===closedId);assert.equal(closed.status,'rejected');assert.equal(closed.review_note,'Synthetic review');
});

test('cancelled source requests with deleted actors retain terminal history without rebuilding an open lock',()=>{
  const cancelled=source()[1];cancelled.id='ffffffff-ffff-4fff-8fff-ffffffffffff';cancelled.status='cancelled';
  cancelled.requester_id=null;cancelled.target_id=null;
  const mapped=mapLegacyAccountDeletionRequests([cancelled],{profiles});
  assert.equal(mapped.ok,true);assert.equal(mapped.rows[0].status,'cancelled');
  assert.equal(mapped.rows[0].requester_id,null);assert.equal(mapped.rows[0].target_id,null);assert.deepEqual(mapped.open,[]);
});

for(const [name,mutate,code] of [
  ['in-flight destructive processing',rows=>{rows[0].status='processing';},'DELETION_PROCESSING_REQUIRES_RECONCILIATION'],
  ['missing target identity on an active request',rows=>{rows[0].target_id=null;},'ACTIVE_DELETION_REQUEST_ACTOR_REQUIRED'],
  ['cross-school target',rows=>{rows[0].school_id='synthetic-other-school';},'DELETION_REQUEST_PROFILE_LINK_REQUIRED'],
  ['unapproved reason code',rows=>{rows[0].reason_code='unknown';},'INVALID_DELETION_REQUEST_ROW'],
  ['invalid pending review state',rows=>{rows[0].reviewer_id=reviewer;},'INVALID_PENDING_DELETION_REVIEW_STATE'],
  ['reviewer outside school',rows=>{rows[1].reviewer_id='ffffffff-ffff-4fff-8fff-ffffffffffff';},'DELETION_REQUEST_REVIEWER_LINK_REQUIRED'],
  ['duplicate open target',rows=>{rows.push({...rows[0],id:'ffffffff-ffff-4fff-8fff-ffffffffffff'});},'DUPLICATE_OPEN_DELETION_REQUEST'],
  ['duplicate source ID',rows=>{rows[1].id=pendingId;},'DUPLICATE_DELETION_REQUEST_ID'],
])test(`deletion mapper rejects ${name}`,()=>{
  const rows=source();mutate(rows);assert.equal(mapLegacyAccountDeletionRequests(rows,{profiles}).code,code);
});

test('deletion request YDB writer is atomic, idempotent and creates no account deletion job',async()=>{
  const mapped=mapLegacyAccountDeletionRequests(source(),{profiles}),requests=new Map(),open=new Map(),calls=[];
  const query=async(strings,...values)=>{
    const sql=strings.join('?');calls.push(sql);
    if(sql.includes('FROM fam_user_profiles'))return profiles.some(row=>row.user_id===values[0]&&row.school_id===values[1])?[[{user_id:values[0]}]]:[[]];
    if(sql.includes('FROM fam_account_deletion_requests')&&sql.includes('exact_school')){
      const row=requests.get(values[16]);if(!row)return [[]];
      return [[{exact_school:row.school_id===values[0],exact_requester:row.requester_id===null?values[1]===true:row.requester_id===values[2],
        exact_target:row.target_id===null?values[3]===true:row.target_id===values[4],exact_role:row.target_role===values[5],
        exact_reason_code:row.reason_code===values[6],exact_reason:row.reason===values[7],exact_status:row.status===values[8],
        exact_reviewer:row.reviewed_by===null?values[9]===true:row.reviewed_by===values[10],exact_reviewed:row.reviewed_at===null?values[11]===true:row.reviewed_at===values[12],
        exact_note:row.review_note===null?values[13]===true:row.review_note===values[14],exact_created:row.created_at===values[15]}]];
    }
    if(sql.includes('FROM fam_account_deletion_requests')&&sql.includes('SELECT request_id')){
      const row=requests.get(values[0]);return row?[[{request_id:row.request_id}]]:[[]];
    }
    if(sql.includes('INSERT INTO fam_account_deletion_requests')){
      requests.set(values[0],{request_id:values[0],school_id:values[1],requester_id:values[2]?null:values[3],target_id:values[4]?null:values[5],
        target_role:values[6],reason_code:values[7],reason:values[8],status:values[9],reviewed_by:values[10]?null:values[11],
        reviewed_at:values[12]?null:values[13],review_note:values[14]?null:values[15],created_at:values[16]});return [[{}]];
    }
    if(sql.includes('FROM fam_account_deletion_open')&&sql.includes('SELECT request_id,school_id')){
      if(sql.includes('exact_created')){
        const row=open.get(values[1]);return row?[[{request_id:row.request_id,school_id:row.school_id,exact_created:row.created_at===values[0]}]]:[[]];
      }
      const row=open.get(values[0]);return row?[[{request_id:row.request_id,school_id:row.school_id}]]:[[]];
    }
    if(sql.includes('FROM fam_account_deletion_open')&&sql.includes('exact_request')){
      const row=open.get(values[3]);if(!row)return [[]];return [[{exact_request:row.request_id===values[0],exact_school:row.school_id===values[1],exact_created:row.created_at===values[2]}]];
    }
    if(sql.includes('INSERT INTO fam_account_deletion_open')){
      open.set(values[0],{target_id:values[0],request_id:values[1],school_id:values[2],created_at:values[3]});return [[{}]];
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  query.begin=async fn=>{const beforeRequests=new Map(requests),beforeOpen=new Map(open);try{return await fn(query);}catch(error){requests.clear();open.clear();for(const [k,v]of beforeRequests)requests.set(k,v);for(const [k,v]of beforeOpen)open.set(k,v);throw error;}};
  const importer=createAccountDeletionRequestYdbImporter(query),expected={ok:true,code:'DELETION_REQUEST_BATCH_IMPORTED',inserted:2,unchanged:0,open_inserted:1,open_unchanged:0,live_import_authorized:false};
  assert.deepEqual(await importer.importBatch(mapped),expected);
  assert.deepEqual(await importer.importBatch(mapped),{...expected,inserted:0,unchanged:2,open_inserted:0,open_unchanged:1});
  assert.equal(open.get(target).request_id,pendingId);assert.ok(calls.every(sql=>!sql.includes('INSERT INTO fam_account_deletion_jobs')));
});

test('terminal request writer permits NULL deleted actors but does not restore either profile',async()=>{
  const cancelled=source()[1];cancelled.id='ffffffff-ffff-4fff-8fff-ffffffffffff';cancelled.status='cancelled';
  cancelled.requester_id=null;cancelled.target_id=null;
  const mapped=mapLegacyAccountDeletionRequests([cancelled],{profiles}),writes=[];let persisted=false;
  const sql=async(strings,...values)=>{
    const text=strings.join('?');
    if(text.includes('FROM fam_user_profiles'))return [[{user_id:values[0]}]];
    if(text.includes('SELECT request_id FROM fam_account_deletion_requests'))return persisted?[[{request_id:cancelled.id}]]:[[]];
    if(text.includes('INSERT INTO fam_account_deletion_requests')){writes.push(values);persisted=true;return [[{}]];}
    throw new Error(`unexpected query: ${text}`);
  };
  sql.begin=async fn=>fn(sql);
  const result=await createAccountDeletionRequestYdbImporter(sql).importBatch(mapped);
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.inserted,1);
  assert.equal(writes.length,1);assert.equal(writes[0][2],true);assert.equal(writes[0][4],true);
  assert.ok(writes[0].includes('cancelled'));
});

test('import plan cannot attach an open lock to terminal history with a NULL target',async()=>{
  const cancelled=source()[1];cancelled.id='ffffffff-ffff-4fff-8fff-ffffffffffff';cancelled.status='cancelled';
  cancelled.requester_id=null;cancelled.target_id=null;
  const mapped=mapLegacyAccountDeletionRequests([cancelled],{profiles});let begins=0;
  const sql=()=>{throw new Error('invalid plan must not query target');};sql.begin=async()=>{begins++;throw new Error('must fail before transaction');};
  const tampered={...mapped,open:[{target_id:target,request_id:cancelled.id,school_id:school,created_at:cancelled.created_at}]};
  assert.equal((await createAccountDeletionRequestYdbImporter(sql).importBatch(tampered)).code,'DELETION_REQUEST_OPEN_PLAN_MISMATCH');
  assert.equal(begins,0);
});

test('empty source account-deletion table is a valid no-op inventory',async()=>{
  const mapped=mapLegacyAccountDeletionRequests([],{profiles});let opened=false;
  const sql=()=>{throw new Error('empty table must not query target');};sql.begin=async fn=>{opened=true;return fn(sql);};
  assert.deepEqual(await createAccountDeletionRequestYdbImporter(sql).importBatch(mapped),
    {ok:true,code:'DELETION_REQUEST_BATCH_IMPORTED',inserted:0,unchanged:0,open_inserted:0,open_unchanged:0,live_import_authorized:false});
  assert.equal(opened,false);
});

test('terminal request import refuses an unexpected open target lock',async()=>{
  const row=source()[1],mapped=mapLegacyAccountDeletionRequests([row],{profiles}),existingOpen=new Map([[row.target_id,{request_id:pendingId,school_id:school,created_at:'2026-11-18T10:00:00Z'}]]);
  const requests=new Map();
  const sql=async(strings,...values)=>{
    const text=strings.join('?');
    if(text.includes('FROM fam_user_profiles'))return [[{user_id:values[0]}]];
    if(text.includes('FROM fam_account_deletion_requests')&&text.includes('SELECT request_id')){
      const current=requests.get(values[0]);return current?[[{request_id:current.request_id}]]:[[]];
    }
    if(text.includes('INSERT INTO fam_account_deletion_requests')){requests.set(values[0],{request_id:values[0]});return [[{}]];}
    if(text.includes('FROM fam_account_deletion_open'))return [[{request_id:existingOpen.get(values[0]).request_id,school_id:school}]];
    throw new Error(`unexpected query: ${text}`);
  };
  sql.begin=async fn=>{const before=new Map(requests);try{return await fn(sql);}catch(error){requests.clear();for(const [k,v]of before)requests.set(k,v);throw error;}};
  const result=await createAccountDeletionRequestYdbImporter(sql).importBatch(mapped);
  assert.equal(result.code,'DELETION_REQUEST_OPEN_UNEXPECTED_CONFLICT');assert.equal(requests.size,0);
});

test('deletion request source schema and YDB workflow remain aligned',()=>{
  const sourceSql=readFileSync(new URL('../../supabase/migrations/20261108194342_account_deletion_requests_and_cleanup.sql',import.meta.url),'utf8');
  const cancelledSql=readFileSync(new URL('../../supabase/migrations/20261108195321_account_deletion_request_cancelled_status.sql',import.meta.url),'utf8');
  const nullableActors=readFileSync(new URL('../app/backend/schema/53_deletion_request_nullable_terminal_actors.yql',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.match(sourceSql,/CREATE TABLE IF NOT EXISTS public\.account_deletion_requests/);assert.match(sourceSql,/status IN \('pending', 'processing', 'approved', 'rejected'\)/);
  assert.ok(cancelledSql.includes("'cancelled'"));assert.match(nullableActors,/ALTER COLUMN requester_id DROP NOT NULL/);
  assert.match(nullableActors,/ALTER COLUMN target_id DROP NOT NULL/);assert.match(workflow,/53_deletion_request_nullable_terminal_actors\.yql/);
  assert.match(workflow,/integration-synthetic-account-deletion-request\.mjs/);
});
