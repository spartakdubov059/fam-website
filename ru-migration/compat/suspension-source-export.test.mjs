import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createPostgresSuspensionSnapshotReader,exportLegacySuspensions} from './suspension-source-export.mjs';
import {legacySuspensionAuditDigest} from './suspension-migration.mjs';
import {createSuspensionYdbImporter} from './suspension-ydb-import.mjs';
import {buildLegalConsultation} from '../app/backend/services/fam-legal-consultation.mjs';

const school='synthetic-suspension-school';
const admin='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0201';
const activeTarget='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0202';
const liftedTarget='cccccccc-cccc-4ccc-8ccc-cccccccc0203';
const activeId='dddddddd-dddd-4ddd-8ddd-dddddddd0204';
const liftedId='eeeeeeee-eeee-4eee-8eee-eeeeeeee0205';
const now='2026-12-03T13:00:00.123456Z';
const suspension=(id,target_id,overrides={})=>({id,school_id:school,target_id,issued_by:admin,target_role:'student',duration_hours:24,
  reason:'Synthetic restriction reason',status:'active',expires_at:'2026-12-04T13:00:00.123456Z',lifted_at:null,lifted_by:null,
  lift_reason:null,created_at:'2026-12-03T12:00:00.654321Z',...overrides});
const rows=[suspension(activeId,activeTarget),suspension(liftedId,liftedTarget,{status:'lifted',
  lifted_at:'2026-12-03T12:30:00.123456Z',lifted_by:admin,lift_reason:'Synthetic lift reason'})];
const profiles=[...new Set(rows.flatMap(row=>[row.target_id,row.issued_by,row.lifted_by].filter(Boolean)))].sort()
  .map(id=>({id,school_id:school}));
const links=profiles.map(({id:user_id,school_id})=>({source_user_id:user_id,user_id,issuer:'https://synthetic.invalid',subject:`synthetic-${user_id}`,school_id}));
const snapshotHash=(items,profileRows)=>createHash('sha256').update(JSON.stringify([
  'fam-ru-account-suspensions-snapshot-v1',[items,profileRows]])).digest('hex');
const makeSnapshot=(items=rows,profileRows=profiles)=>({ok:true,suspensions:items,profiles:profileRows,snapshotDigest:snapshotHash(items,profileRows)});
const review=items=>items.map(row=>({source_id:row.id,source_sha256:legacySuspensionAuditDigest(row),decision:'retain',reason_code:null,
  reviewed_by:admin,reviewed_at:now}));
const readerFor=snapshots=>({readSnapshot:async()=>snapshots.shift()??snapshots.at(-1)});

function poolFor({sourceRows=rows,sourceProfiles=profiles}={}){
  const calls=[];let released=0;
  const client={async query(sql,values){
    calls.push({sql,values});
    if(sql.startsWith('BEGIN')||sql==='COMMIT'||sql==='ROLLBACK')return {rows:[]};
    if(sql.includes('public.account_suspensions'))return {rows:sourceRows.filter(row=>!values[0]||row.id>values[0]).slice(0,values[1])};
    if(sql.includes('public.profiles'))return {rows:sourceProfiles.filter(row=>values[0].includes(row.id)).sort((a,b)=>a.id.localeCompare(b.id))};
    throw new Error('unexpected source query');
  },release(){released++;}};
  return {pool:{connect:async()=>client},calls,released:()=>released};
}

test('reader uses a read-only repeatable snapshot and excludes auth, email, and credentials',async()=>{
  const fixture=poolFor(),result=await createPostgresSuspensionSnapshotReader(fixture.pool).readSnapshot();
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(fixture.calls[0].sql,'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const suspensionSql=fixture.calls.find(call=>call.sql.includes('public.account_suspensions')).sql;
  assert.doesNotMatch(suspensionSql,/auth\.users|email|password|token|metadata/i);
  assert.deepEqual(fixture.calls.find(call=>call.sql.includes('public.profiles')).values,[[...profiles.map(row=>row.id)]]);
  assert.equal(fixture.released(),1);
});

test('export preserves active restrictions and reviewed issue/lift events without authorizing live import',async()=>{
  const snapshot=makeSnapshot();
  const result=await exportLegacySuspensions({snapshotReader:readerFor([snapshot,snapshot]),linkedProfiles:links,
    auditReviewManifest:review(rows),snapshotAt:now});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.row_count,2);
  assert.equal(result.mapping.open.length,1);
  assert.deepEqual(result.mapping.audit_events.map(({suspension_id,action})=>[suspension_id,action]),[
    [activeId,'issued'],[liftedId,'issued'],[liftedId,'lifted'],
  ]);
});

test('export requires stable source, linked accounts and per-row digest-bound audit decisions',async()=>{
  const good=makeSnapshot();
  const changed=makeSnapshot([suspension(activeId,activeTarget,{reason:'Changed reason that remains sufficiently long'})]);
  assert.equal((await exportLegacySuspensions({snapshotReader:readerFor([good,changed]),linkedProfiles:links,
    auditReviewManifest:review(rows),snapshotAt:now})).code,'SUSPENSION_SOURCE_CHANGED_DURING_EXPORT');
  assert.equal((await exportLegacySuspensions({snapshotReader:readerFor([good,good]),linkedProfiles:links.slice(0,1),
    auditReviewManifest:review(rows),snapshotAt:now})).code,'SUSPENSION_UNLINKED_ACCOUNT');
  assert.equal((await exportLegacySuspensions({snapshotReader:readerFor([good,good]),linkedProfiles:links,
    auditReviewManifest:[],snapshotAt:now})).code,'INVALID_SUSPENSION_AUDIT_REVIEW_MANIFEST');
  const badReview=review(rows);badReview[0].source_sha256='a'.repeat(64);
  assert.equal((await exportLegacySuspensions({snapshotReader:readerFor([good,good]),linkedProfiles:links,
    auditReviewManifest:badReview,snapshotAt:now})).code,'SUSPENSION_AUDIT_REVIEW_CONTENT_MISMATCH');
});

test('source reader keyset pagination respects bounded pages and includes each row',async()=>{
  const fixture=poolFor(),result=await createPostgresSuspensionSnapshotReader(fixture.pool).readSnapshot({pageSize:1,maxRows:10});
  assert.equal(result.ok,true,JSON.stringify(result));
  const pages=fixture.calls.filter(call=>call.sql.includes('public.account_suspensions'));
  assert.equal(pages.length,3);
  assert.deepEqual(pages[1].values,[activeId,1]);
  assert.equal((await createPostgresSuspensionSnapshotReader(fixture.pool).readSnapshot({pageSize:0})).code,'INVALID_SUSPENSION_EXPORT_CONFIG');
});

test('empty source is an explicit no-op and never opens a target transaction',async()=>{
  const empty=makeSnapshot([],[]);
  const exported=await exportLegacySuspensions({snapshotReader:readerFor([empty,empty]),linkedProfiles:[],auditReviewManifest:[],snapshotAt:now});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.deepEqual(exported.mapping.rows,[]);
  let opened=false;const sql=()=>{throw new Error('no target query expected');};sql.begin=async fn=>{opened=true;return fn(sql);};
  assert.deepEqual(await createSuspensionYdbImporter(sql).importBatch(exported.mapping),{
    ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted:0,unchanged:0,open_inserted:0,open_unchanged:0,
    audit_inserted:0,audit_unchanged:0,audit_reviewed:0,audit_excluded:0,audit_complete:true,live_import_authorized:false,
  });
  assert.equal(opened,false);
});

test('source read errors roll back the read-only transaction and release the connection',async()=>{
  const calls=[];let released=0;
  const pool={connect:async()=>({query:async sql=>{calls.push(sql);if(sql.includes('public.account_suspensions'))throw Error('offline');return {rows:[]};},release(){released++;}})};
  const result=await createPostgresSuspensionSnapshotReader(pool).readSnapshot();
  assert.equal(result.code,'SUSPENSION_SOURCE_READ_FAILED');assert.ok(calls.includes('ROLLBACK'));assert.equal(released,1);
});

test('LEGAL classifies restriction export as external processing, access control, and student data',()=>{
  const result=buildLegalConsultation({scope:'FAM_RU',branch:'codex/fam-ru-legal-preflight-20261203',revision:'a'.repeat(40),
    changedFiles:['ru-migration/compat/suspension-source-export.mjs']});
  assert.deepEqual(result.risk_categories,['access_control','external_processing','student_data_handling']);
  assert.equal(result.human_review_required,true);assert.equal(result.legal_opinion,false);assert.equal(result.release_authority,false);
});

test('synthetic suspension rehearsal calls source exporter before YDB import',()=>{
  const source=readFileSync(new URL('./integration-synthetic-suspension-import.mjs',import.meta.url),'utf8');
  assert.match(source,/exportLegacySuspensions/);assert.match(source,/createSuspensionYdbImporter/);
});

test('independent audit reviewer is read in the same snapshot and must have a verified link',async()=>{
  const reviewer='ffffffff-ffff-4fff-8fff-ffffffff0206';
  const reviewerProfile={id:reviewer,school_id:school};
  const fixture=poolFor({sourceProfiles:[...profiles,reviewerProfile]});
  const snapshotReader=createPostgresSuspensionSnapshotReader(fixture.pool);
  const auditReviewManifest=review(rows).map(row=>({...row,reviewed_by:reviewer}));
  const reviewerLink={source_user_id:reviewer,user_id:reviewer,school_id:school,
    issuer:'https://synthetic.invalid',subject:'synthetic-reviewer'};
  const exported=await exportLegacySuspensions({snapshotReader,linkedProfiles:[...links,reviewerLink],
    auditReviewManifest,snapshotAt:now});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.ok(fixture.calls.filter(call=>call.sql.includes('public.profiles')).every(call=>call.values[0].includes(reviewer)));
  assert.equal((await exportLegacySuspensions({snapshotReader,linkedProfiles:links,auditReviewManifest,snapshotAt:now})).code,
    'SUSPENSION_UNLINKED_ACCOUNT');
});
