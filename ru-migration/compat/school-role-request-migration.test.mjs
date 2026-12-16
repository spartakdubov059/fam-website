import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacySchoolRoleRequests} from './school-role-request-migration.mjs';
import {createSchoolRoleRequestYdbImporter} from './school-role-request-ydb-import.mjs';

const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',admin='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const school='synthetic-school-role',requestOld='cccccccc-cccc-4ccc-8ccc-cccccccccccc',requestNew='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const profiles=[{user_id:user,issuer:'https://login.yandex.ru',subject:'123456789',school_id:school},
  {user_id:admin,issuer:'https://login.yandex.ru',subject:'987654321',school_id:school}];
const source=()=>[
  {id:requestOld,user_id:user,school_id:school,applicant_note:'Участник Ученического совета',status:'rejected',created_at:'2026-11-20T10:00:00.123456Z',review_started_by:admin,review_started_at:'2026-11-20T11:00:00Z',reviewed_by:admin,reviewed_at:'2026-11-20T12:00:00Z',review_note:'Synthetic decision note'},
  {id:requestNew,user_id:user,school_id:school,applicant_note:'Администратор',status:'pending',created_at:'2026-11-21T10:00:00Z',review_started_by:null,review_started_at:null,reviewed_by:null,reviewed_at:null,review_note:null},
];

test('role request mapper preserves every source request in history and selects latest projection',()=>{
  const mapped=mapLegacySchoolRoleRequests(source(),{profiles});
  assert.equal(mapped.ok,true);assert.equal(mapped.source_request_count,2);assert.equal(mapped.requests.length,1);
  assert.equal(mapped.requests[0].request_id,requestNew);assert.equal(mapped.requests[0].requested_role,'school_admin');
  assert.equal(mapped.requests[0].review_note,null);assert.equal(mapped.history.length,4);
  const old=mapped.history.filter(row=>row.request_id===requestOld);
  assert.deepEqual(old.map(row=>[row.action,row.status]).sort(),[['rejected','rejected'],['review_started','reviewing'],['submitted','pending']].sort());
  assert.equal(old.find(row=>row.action==='rejected').review_note,'Synthetic decision note');
  assert.ok(old.every(row=>row.actor_id===user||row.actor_id===admin));
});

for(const [name,mutate,code] of [
  ['unknown applicant',rows=>{rows[0].user_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';},'SCHOOL_ROLE_REQUEST_APPLICANT_LINK_REQUIRED'],
  ['cross-school applicant',rows=>{rows[0].school_id='synthetic-other-school';},'SCHOOL_ROLE_REQUEST_APPLICANT_LINK_REQUIRED'],
  ['unrecognized role note',rows=>{rows[0].applicant_note='Other personal explanation';},'UNSUPPORTED_SCHOOL_ROLE_REQUEST_NOTE'],
  ['free-form control characters in review note',rows=>{rows[0].review_note='bad\u0000note';},'INVALID_SCHOOL_ROLE_REQUEST_ROW'],
  ['invalid pending review state',rows=>{rows[1].review_started_at='2026-11-21T11:00:00Z';},'INVALID_PENDING_SCHOOL_ROLE_REVIEW_STATE'],
  ['unknown reviewer',rows=>{rows[0].reviewed_by='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';},'SCHOOL_ROLE_REQUEST_REVIEWER_LINK_REQUIRED'],
  ['note without linked review event',rows=>{rows[0].reviewed_by=null;},'REVIEW_NOTE_WITHOUT_REVIEW_AUDIT_LINK'],
  ['duplicate request id',rows=>{rows[1].id=requestOld;},'DUPLICATE_SCHOOL_ROLE_REQUEST_ID'],
])test(`role request mapper rejects ${name}`,()=>{
  const rows=source();mutate(rows);assert.equal(mapLegacySchoolRoleRequests(rows,{profiles}).code,code);
});

test('role request target importer restores full history, writes latest request and supports exact replay without role changes',async()=>{
  const mapped=mapLegacySchoolRoleRequests(source(),{profiles}),audit=new Map(),requests=new Map(),calls=[];
  const key=(issuer,subject)=>`${issuer}\0${subject}`;
  const query=async(strings,...values)=>{
    const sql=strings.join('?');calls.push(sql);
    if(sql.includes('FROM fam_user_profiles')){
      const byIdentity=sql.includes('issuer =');
      const userId=byIdentity?values[2]:values[0],schoolId=byIdentity?values[3]:values[1];
      const profile=profiles.find(row=>row.user_id===userId&&row.school_id===schoolId);
      if(byIdentity&&profile?.issuer!==values[0]||byIdentity&&profile?.subject!==values[1])return [[]];
      return profile?[[{user_id:userId}]]:[[]];
    }
    if(sql.includes('FROM fam_school_role_request_audit')&&sql.includes('SELECT event_id')){
      const row=audit.get(values[0]);return row?[[{event_id:row.event_id}]]:[[]];
    }
    if(sql.includes('FROM fam_school_role_request_audit')&&sql.includes('exact_request')){
      const row=audit.get(values[9]);if(!row)return [[]];
      return [[{exact_request:row.request_id===values[0],exact_school:row.school_id===values[1],exact_actor:row.actor_id===values[2],
        exact_role:row.requested_role===values[3],exact_action:row.action===values[4],exact_status:row.status===values[5],
        exact_note:row.review_note===null?values[6]===true:row.review_note===values[7],exact_created:row.created_at===values[8]}]];
    }
    if(sql.includes('INSERT INTO fam_school_role_request_audit')){
      audit.set(values[0],{event_id:values[0],request_id:values[1],school_id:values[2],actor_id:values[3],requested_role:values[4],action:values[5],status:values[6],
        review_note:values[7]?null:values[8],created_at:values[9]});return [[{}]];
    }
    if(sql.includes('FROM fam_school_role_requests')&&sql.includes('exact_id')){
      const row=requests.get(key(values[16],values[17]));if(!row)return [[]];
      return [[{exact_id:row.request_id===values[0],exact_user:row.user_id===values[1],exact_school:row.school_id===values[2],exact_role:row.requested_role===values[3],exact_status:row.status===values[4],
        exact_started_by:row.review_started_by===null?values[5]===true:row.review_started_by===values[6],exact_started_at:row.review_started_at===null?values[7]===true:row.review_started_at===values[8],
        exact_reviewed_by:row.reviewed_by===null?values[9]===true:row.reviewed_by===values[10],exact_reviewed_at:row.reviewed_at===null?values[11]===true:row.reviewed_at===values[12],
        exact_note:row.review_note===null?values[13]===true:row.review_note===values[14],exact_created:row.created_at===values[15]}]];
    }
    if(sql.includes('FROM fam_school_role_requests')&&sql.includes('SELECT request_id')){
      const row=requests.get(key(values[0],values[1]));return row?[[{request_id:row.request_id}]]:[[]];
    }
    if(sql.includes('INSERT INTO fam_school_role_requests')){
      requests.set(key(values[0],values[1]),{issuer:values[0],subject:values[1],request_id:values[2],user_id:values[3],school_id:values[4],
        requested_role:values[5],status:values[6],review_started_by:values[7]?null:values[8],review_started_at:values[9]?null:values[10],
        reviewed_by:values[11]?null:values[12],reviewed_at:values[13]?null:values[14],review_note:values[15]?null:values[16],created_at:values[17]});return [[{}]];
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  query.begin=async fn=>{const beforeAudit=new Map(audit),beforeRequests=new Map(requests);try{return await fn(query);}catch(error){audit.clear();requests.clear();for(const [k,v]of beforeAudit)audit.set(k,v);for(const [k,v]of beforeRequests)requests.set(k,v);throw error;}};
  const importer=createSchoolRoleRequestYdbImporter(query);
  const expected={ok:true,code:'SCHOOL_ROLE_REQUEST_BATCH_IMPORTED',requests_inserted:1,requests_unchanged:0,history_inserted:4,history_unchanged:0,source_request_count:2,live_import_authorized:false};
  assert.deepEqual(await importer.importBatch(mapped),expected);
  assert.deepEqual(await importer.importBatch(mapped),{...expected,requests_inserted:0,requests_unchanged:1,history_inserted:0,history_unchanged:4});
  assert.equal(requests.get(key(profiles[0].issuer,profiles[0].subject)).request_id,requestNew);
  assert.ok(calls.every(sql=>!sql.includes('UPDATE fam_user_profiles')),'historical import cannot grant roles');
});

test('role request importer rejects incomplete history before opening YDB transaction',async()=>{
  const mapped=mapLegacySchoolRoleRequests(source(),{profiles}),bad={...mapped,history:mapped.history.filter(row=>row.request_id!==requestOld)};let opened=false;
  const sql=()=>{throw new Error('must not query');};sql.begin=async fn=>{opened=true;return fn(sql);};
  assert.equal((await createSchoolRoleRequestYdbImporter(sql).importBatch(bad)).ok,false);
  assert.equal(opened,false);
});

test('role request audit note schema is private and applied by the synthetic YDB workflow',()=>{
  const schema=readFileSync(new URL('../app/backend/schema/50_school_role_audit_note.yql',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.match(schema,/ALTER TABLE fam_school_role_request_audit ADD COLUMN review_note Utf8\?/);
  assert.match(workflow,/schema\/50_school_role_audit_note\.yql/);
  assert.match(workflow,/integration-synthetic-school-role-request\.mjs/);
});
