import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildLegalConsultation} from '../app/backend/services/fam-legal-consultation.mjs';
import {createPostgresSchoolRoleRequestSnapshotReader,exportLegacySchoolRoleRequests} from './school-role-request-source-export.mjs';

const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const admin='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const older='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const newer='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const school='synthetic-school-role';
const sourceRows=()=>[
  {id:older,user_id:user,school_id:school,applicant_note:'Участник Ученического совета',status:'rejected',
    created_at:'2026-11-20T10:00:00.123456Z',review_started_by:admin,review_started_at:'2026-11-20T11:00:00.000000Z',
    reviewed_by:admin,reviewed_at:'2026-11-20T12:00:00.000000Z'},
  {id:newer,user_id:user,school_id:school,applicant_note:'Администратор',status:'pending',
    created_at:'2026-11-21T10:00:00.000000Z',review_started_by:null,review_started_at:null,reviewed_by:null,reviewed_at:null},
];
const sourceProfiles=()=>[{id:user,school_id:school},{id:admin,school_id:school}];
const linkedProfiles=[{user_id:user,issuer:'https://login.yandex.ru',subject:'123456789',school_id:school},
  {user_id:admin,issuer:'https://login.yandex.ru',subject:'987654321',school_id:school}];

function readerPool({requests=sourceRows(),profiles=sourceProfiles(),failRequest=false}={}){
  const calls=[];let connections=0;
  return {calls,get connections(){return connections;},pool:{async connect(){
    connections++;
    return {async query(sql,values=[]){
      calls.push({sql,values});
      if(sql.startsWith('BEGIN TRANSACTION'))return {rows:[]};
      if(sql==='COMMIT'||sql==='ROLLBACK')return {rows:[]};
      if(sql.includes('FROM public.school_admin_requests')){
        if(failRequest)throw Error('synthetic source failure');
        const [after,limit]=values;
        const filtered=requests.filter(row=>after===null||row.id>after).sort((a,b)=>a.id.localeCompare(b.id));
        return {rows:filtered.slice(0,limit)};
      }
      if(sql.includes('FROM public.profiles')){
        assert.deepEqual(values[0],[...new Set(requests.flatMap(row=>[row.user_id,row.review_started_by,row.reviewed_by]).filter(Boolean))].sort());
        return {rows:profiles.filter(row=>values[0].includes(row.id)).sort((a,b)=>a.id.localeCompare(b.id))};
      }
      throw Error(`unexpected query: ${sql}`);
    },release(){calls.push({sql:'RELEASE',values:[]});}};
  }}};
}

test('school role request snapshot reads only minimized fields in a read-only repeatable snapshot',async()=>{
  const fixture=readerPool();
  const snapshot=await createPostgresSchoolRoleRequestSnapshotReader(fixture.pool).readSnapshot({pageSize:1,maxRows:10});
  assert.equal(snapshot.ok,true);
  assert.equal(snapshot.requests.length,2);
  assert.equal(snapshot.profiles.length,2);
  assert.ok(fixture.calls.some(call=>call.sql==='BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  assert.ok(fixture.calls.some(call=>call.sql==='COMMIT'));
  assert.equal(fixture.calls.some(call=>call.sql==='ROLLBACK'),false);
  const requestSql=fixture.calls.filter(call=>call.sql.includes('FROM public.school_admin_requests')).map(call=>call.sql).join('\n');
  assert.match(requestSql,/applicant_note/);
  assert.doesNotMatch(requestSql,/review_note|auth\.users|email|metadata|password|token/i);
  assert.equal(fixture.connections,1);
});

test('school role request export preserves status history, omits free-form notes and never grants roles',async()=>{
  const fixture=readerPool();
  const snapshotReader=createPostgresSchoolRoleRequestSnapshotReader(fixture.pool);
  const result=await exportLegacySchoolRoleRequests({snapshotReader,linkedProfiles,pageSize:2,maxRows:10});
  assert.equal(result.ok,true);
  assert.equal(result.row_count,2);
  assert.deepEqual(result.source_tables,['public.school_admin_requests','public.profiles']);
  assert.equal(result.mapping.requests.length,1);
  assert.equal(result.mapping.requests[0].requested_role,'school_admin');
  assert.equal(result.mapping.requests[0].status,'pending');
  assert.equal(result.mapping.history.length,4);
  assert.ok(result.mapping.history.every(row=>row.review_note===null));
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.mapping.live_import_authorized,false);
  assert.ok(fixture.calls.filter(call=>call.sql.includes('FROM public.school_admin_requests')).length>=2,
    'two complete source snapshots must be read');
});

test('school role request export fails closed on drift, missing linked reviewers and unknown role text',async()=>{
  let turn=0;
  const drifting={async readSnapshot(){
    turn++;
    const requests=sourceRows();if(turn===2)requests[0].status='approved';
    const profiles=sourceProfiles();
    const {createHash}=await import('node:crypto');
    const snapshotDigest=createHash('sha256').update(JSON.stringify(['fam-ru-school-role-requests-v1',[requests,profiles]])).digest('hex');
    return {ok:true,requests,profiles,snapshotDigest};
  }};
  assert.equal((await exportLegacySchoolRoleRequests({snapshotReader:drifting,linkedProfiles})).code,
    'SCHOOL_ROLE_REQUEST_SOURCE_CHANGED_DURING_EXPORT');

  const fixture=readerPool();
  assert.equal((await exportLegacySchoolRoleRequests({snapshotReader:createPostgresSchoolRoleRequestSnapshotReader(fixture.pool),
    linkedProfiles:[linkedProfiles[0]]})).code,'SCHOOL_ROLE_REQUEST_REVIEWER_LINK_REQUIRED');

  const unknown=readerPool({requests:sourceRows().map((row,index)=>index?row:{...row,applicant_note:'вольный текст'})});
  const unknownResult=await exportLegacySchoolRoleRequests({snapshotReader:createPostgresSchoolRoleRequestSnapshotReader(unknown.pool),linkedProfiles});
  assert.equal(unknownResult.code,'UNSUPPORTED_SCHOOL_ROLE_REQUEST_NOTE');
});

test('source reader rolls back and releases its connection after a failed request read',async()=>{
  const fixture=readerPool({failRequest:true});
  const snapshot=await createPostgresSchoolRoleRequestSnapshotReader(fixture.pool).readSnapshot();
  assert.equal(snapshot.code,'SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');
  assert.ok(fixture.calls.some(call=>call.sql==='ROLLBACK'));
  assert.ok(fixture.calls.some(call=>call.sql==='RELEASE'));
});

test('empty source role-request inventory is an explicit no-op, not an inferred role grant',async()=>{
  const fixture=readerPool({requests:[],profiles:[]});
  const result=await exportLegacySchoolRoleRequests({snapshotReader:createPostgresSchoolRoleRequestSnapshotReader(fixture.pool),linkedProfiles:[]});
  assert.equal(result.ok,true);
  assert.equal(result.row_count,0);
  assert.deepEqual(result.mapping.requests,[]);
  assert.deepEqual(result.mapping.history,[]);
});

test('LEGAL classifies role-request source export as access-controlled student data and external processing',()=>{
  const guidance=buildLegalConsultation({scope:'FAM_RU',branch:'codex/fam-ru-legal-preflight-20261203',
    revision:'f'.repeat(40),changedFiles:[
      'ru-migration/compat/school-role-request-source-export.mjs',
      'ru-migration/compat/school-role-request-source-export.test.mjs',
    ]});
  assert.deepEqual(guidance.risk_categories,['access_control','external_processing','student_data_handling']);
  assert.equal(guidance.human_review_required,true);
  assert.equal(guidance.legal_opinion,false);
  assert.equal(guidance.release_authority,false);
  assert.equal(guidance.source_verification.status,'not_performed');
  assert.ok(guidance.risk_options.every(row=>row.recommendation&&row.alternatives.length&&row.qa_acceptance_check));
});

test('role request exporter is discoverable in syntax CI and does not modify production migration files',()=>{
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-sdk-compat.yml',import.meta.url),'utf8');
  const rehearsal=readFileSync(new URL('./integration-synthetic-school-role-request.mjs',import.meta.url),'utf8');
  assert.match(workflow,/npm test --prefix ru-migration\/compat/);
  assert.match(rehearsal,/exportLegacySchoolRoleRequests/);
  assert.match(rehearsal,/createSchoolRoleRequestYdbImporter/);
  assert.doesNotMatch(rehearsal,/mapLegacySchoolRoleRequests/);
  assert.equal(readFileSync(new URL('../../supabase/migrations/20261108164403_add_verified_school_admin_request_workflow.sql',import.meta.url),'utf8')
    .includes('CREATE TABLE IF NOT EXISTS public.school_admin_requests'),true);
});
