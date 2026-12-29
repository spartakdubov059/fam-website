import {deletionJobDigest} from './deletion-cutover-reconciliation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createPostgresAccountDeletionRequestSnapshotReader,exportLegacyAccountDeletionRequests,
  legacyAccountDeletionRequestReviewDigest} from './account-deletion-request-source-export.mjs';
import {buildLegalConsultation} from '../app/backend/services/fam-legal-consultation.mjs';

const requester='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0101',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0102';
const reviewer='cccccccc-cccc-4ccc-8ccc-cccccccc0103',school='synthetic-deletion-school';
const targetRequester='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0104',targetUser='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0105';
const targetReviewer='cccccccc-cccc-4ccc-8ccc-cccccccc0106';
const pendingId='dddddddd-dddd-4ddd-8ddd-dddddddd0107',closedId='eeeeeeee-eeee-4eee-8eee-eeeeeeee0108';
const row=(id,overrides={})=>({id,school_id:school,requester_id:requester,target_id:target,target_role:'student',reason_code:'other',
  reason:'Synthetic reason with enough detail',status:'pending',reviewer_id:null,reviewed_at:null,review_note:null,
  created_at:'2026-11-20T10:00:00.123456Z',...overrides});
const requests=[row(pendingId),row(closedId,{requester_id:reviewer,target_id:requester,target_role:'council_member',
  reason_code:'spam',reason:'Synthetic historical reason with enough detail',status:'rejected',reviewer_id:reviewer,
  reviewed_at:'2026-11-20T11:00:00Z',review_note:'Synthetic review note'})];
const profiles=[requester,target,reviewer].map(id=>({id,school_id:school}));
const links=[
  {source_user_id:requester,user_id:targetRequester,issuer:'https://synthetic.invalid',subject:'requester',school_id:school},
  {source_user_id:target,user_id:targetUser,issuer:'https://synthetic.invalid',subject:'target',school_id:school},
  {source_user_id:reviewer,user_id:targetReviewer,issuer:'https://synthetic.invalid',subject:'reviewer',school_id:school},
];
const snapDigest=(rows,sourceProfiles)=>createHash('sha256').update(JSON.stringify([
  'fam-ru-account-deletion-request-snapshot-v1',rows,sourceProfiles])).digest('hex');
const makeSnapshot=(rows=requests,sourceProfiles=profiles)=>({ok:true,requests:rows,profiles:sourceProfiles,
  snapshotDigest:snapDigest(rows,sourceProfiles)});
const manifest=rows=>rows.map(item=>({source_id:item.id,source_sha256:legacyAccountDeletionRequestReviewDigest(item),decision:'approved'}));
const readerFor=snapshots=>({readSnapshot:async()=>snapshots.shift()??snapshots.at(-1)});

function poolFor({sourceRows=requests,sourceProfiles=profiles}={}){
  const calls=[];let released=0;
  const client={async query(sql,values){
    calls.push({sql,values});
    if(sql.startsWith('BEGIN')||sql==='COMMIT'||sql==='ROLLBACK')return {rows:[]};
    if(sql.includes('public.account_deletion_requests'))return {rows:sourceRows.filter(item=>!values[0]||item.id>values[0]).slice(0,values[1])};
    if(sql.includes('public.profiles'))return {rows:sourceProfiles.filter(item=>values[0].includes(item.id)).sort((a,b)=>a.id.localeCompare(b.id))};
    throw new Error('unexpected source query');
  },release(){released++;}};
  return {pool:{connect:async()=>client},calls,released:()=>released};
}

const emptyJobs={readSnapshot:async digest=>({request_snapshot_digest:digest,jobs:[],profiles:[],decisions:[]})};

test('read-only source reader selects request fields and minimum profile links, omitting masked emails and auth data',async()=>{
  const fixture=poolFor(),result=await createPostgresAccountDeletionRequestSnapshotReader(fixture.pool).readSnapshot();
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(fixture.calls[0].sql,'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const requestSql=fixture.calls.find(call=>call.sql.includes('public.account_deletion_requests')).sql;
  assert.doesNotMatch(requestSql,/requester_email_masked|target_email_masked|auth\.users|password|token|metadata/i);
  assert.deepEqual(fixture.calls.find(call=>call.sql.includes('public.profiles')).values,[[requester,target,reviewer].sort()]);
  assert.equal(fixture.released(),1);
});

test('export maps reviewer, requester and target links, preserves request/review history, and grants no live import',async()=>{
  const current=makeSnapshot();
  const result=await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),linkedProfiles:links,reviewManifest:manifest(requests),deletionInventoryReader:emptyJobs});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.source_table,'public.account_deletion_requests');
  assert.deepEqual(result.mapping.open,[{target_id:targetUser,request_id:pendingId,school_id:school,created_at:requests[0].created_at}]);
  const pending=result.mapping.rows.find(item=>item.request_id===pendingId);
  assert.equal(pending.requester_id,targetRequester);assert.equal(pending.target_id,targetUser);
  const closed=result.mapping.rows.find(item=>item.request_id===closedId);
  assert.equal(closed.reviewed_by,targetReviewer);assert.equal(closed.review_note,'Synthetic review note');
});

test('export preserves NULL deleted actors on terminal history and rejects the same gap on pending requests',async()=>{
  const historical=row(closedId,{requester_id:null,target_id:null,status:'cancelled',reviewer_id:reviewer,
    reviewed_at:'2026-11-20T11:00:00Z',review_note:'Synthetic cancellation review'});
  const snapshot=makeSnapshot([historical],[{id:reviewer,school_id:school}]);
  const result=await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([snapshot,snapshot]),
    linkedProfiles:[links[2]],reviewManifest:manifest([historical]),deletionInventoryReader:emptyJobs});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.mapping.rows[0].requester_id,null);
  assert.equal(result.mapping.rows[0].target_id,null);assert.deepEqual(result.mapping.open,[]);
  const pending=row(pendingId,{requester_id:null});
  const pendingSnapshot=makeSnapshot([pending],[{id:target,school_id:school}]);
  const blocked=await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([pendingSnapshot,pendingSnapshot]),
    linkedProfiles:[links[1]],reviewManifest:manifest([pending])});
  assert.equal(blocked.code,'ACTIVE_DELETION_REQUEST_ACTOR_REQUIRED');
});

test('export requires a digest-bound review decision for every row and rejects changed text',async()=>{
  const current=makeSnapshot();
  assert.equal((await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),linkedProfiles:links})).code,
    'DELETION_REQUEST_REVIEW_REQUIRED');
  const altered=makeSnapshot([row(pendingId,{reason:'Different sensitive reason with enough detail'}),requests[1]]);
  assert.equal((await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,altered]),linkedProfiles:links,reviewManifest:manifest(requests)})).code,
    'DELETION_REQUEST_SOURCE_CHANGED_DURING_EXPORT');
  const wrongReview=manifest(requests);wrongReview[0].source_sha256='a'.repeat(64);
  assert.equal((await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),linkedProfiles:links,reviewManifest:wrongReview})).code,
    'DELETION_REQUEST_REVIEW_CONTENT_MISMATCH');
});

test('export refuses unlinked identities, school mismatch and processing deletion jobs',async()=>{
  const current=makeSnapshot();
  assert.equal((await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),linkedProfiles:links.slice(0,2),reviewManifest:manifest(requests)})).code,
    'DELETION_REQUEST_UNLINKED_ACCOUNT');
  const wrongSchool=links.map(item=>({...item}));wrongSchool[0].school_id='other-school';
  assert.equal((await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),linkedProfiles:wrongSchool,reviewManifest:manifest(requests)})).code,
    'DELETION_REQUEST_LINKED_PROFILES_INVALID');
  const processing=row(pendingId,{status:'processing'}),processingSnapshot=makeSnapshot([processing]);
  const result=await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([processingSnapshot,processingSnapshot]),
    linkedProfiles:links,reviewManifest:manifest([processing])});
  assert.equal(result.code,'DELETION_PROCESSING_REQUIRES_RECONCILIATION');
});

test('source reader keyset pagination keeps every request and enforces bounded page sizes',async()=>{
  const fixture=poolFor(),reader=createPostgresAccountDeletionRequestSnapshotReader(fixture.pool);
  const result=await reader.readSnapshot({pageSize:1,maxRows:10});
  assert.equal(result.ok,true,JSON.stringify(result));
  const pages=fixture.calls.filter(call=>call.sql.includes('public.account_deletion_requests'));
  assert.equal(pages.length,3);
  assert.deepEqual(pages[1].values,[pendingId,1]);
  assert.equal((await reader.readSnapshot({pageSize:0})).code,'INVALID_DELETION_REQUEST_EXPORT_CONFIG');
});

test('source query errors roll back the read-only transaction and release the connection',async()=>{
  const calls=[];let released=0;
  const pool={connect:async()=>({query:async sql=>{calls.push(sql);if(sql.includes('public.account_deletion_requests'))throw Error('offline');return {rows:[]};},release(){released++;}})};
  const result=await createPostgresAccountDeletionRequestSnapshotReader(pool).readSnapshot();
  assert.equal(result.code,'DELETION_REQUEST_SOURCE_READ_FAILED');assert.ok(calls.includes('ROLLBACK'));assert.equal(released,1);
});

test('LEGAL classifies exporter as external processing, access control, and student data without release authority',()=>{
  const result=buildLegalConsultation({scope:'FAM_RU',branch:'codex/fam-ru-legal-preflight-20261203',revision:'a'.repeat(40),
    changedFiles:['ru-migration/compat/account-deletion-request-source-export.mjs']});
  assert.deepEqual(result.risk_categories,['access_control','external_processing','student_data_handling']);
  assert.equal(result.human_review_required,true);assert.equal(result.legal_opinion,false);assert.equal(result.release_authority,false);
});

test('synthetic deletion-request rehearsal runs source exporter and mapper before the YDB writer',()=>{
  const source=readFileSync(new URL('./integration-synthetic-account-deletion-request.mjs',import.meta.url),'utf8');
  assert.match(source,/exportLegacyAccountDeletionRequests/);assert.match(source,/createAccountDeletionRequestYdbImporter/);
});

test('nonempty export requires separate deletion-job inventory',async()=>{
  const current=makeSnapshot();
  const result=await exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),
    linkedProfiles:links,reviewManifest:manifest(requests)});
  assert.equal(result.code,'DELETION_JOB_INVENTORY_REQUIRED');
});

test('deletion export rejects changing job inventory and active deletion targets',async()=>{
  const current=makeSnapshot();
  const options=()=>({snapshotReader:readerFor([current,current]),linkedProfiles:links,reviewManifest:manifest(requests)});
  let calls=0;
  const changed=await exportLegacyAccountDeletionRequests({...options(),deletionInventoryReader:{
    readSnapshot:async digest=>({request_snapshot_digest:digest,jobs:[],profiles:[],decisions:[],revision:++calls})
  }});
  assert.equal(changed.code,'DELETION_JOB_INVENTORY_CHANGED');
  const job={id:pendingId,user_id:targetUser,status:'processing'};
  const active=await exportLegacyAccountDeletionRequests({...options(),deletionInventoryReader:{
    readSnapshot:async digest=>({request_snapshot_digest:digest,jobs:[job],profiles:[{user_id:targetUser,active:true}],decisions:[]})
  }});
  assert.equal(active.code,'DELETION_RECONCILIATION_REQUIRED');
});

test('reviewed inactive deletion jobs must belong to linked accounts',async()=>{
  const current=makeSnapshot();
  const job={id:pendingId,user_id:targetUser,status:'processing'};
  const inventory={jobs:[job],profiles:[{user_id:targetUser,active:false}],
    decisions:[{job_id:job.id,source_sha256:deletionJobDigest(job),action:'resume_with_new_lease'}]};
  const run=()=>exportLegacyAccountDeletionRequests({snapshotReader:readerFor([current,current]),linkedProfiles:links,
    reviewManifest:manifest(requests),deletionInventoryReader:{readSnapshot:async digest=>({...inventory,request_snapshot_digest:digest})}});
  assert.equal((await run()).code,'DELETION_JOB_RESUME_REQUIRED');
  inventory.decisions[0].action='completed_verified';
  job.status='completed';
  inventory.decisions[0].source_sha256=deletionJobDigest(job);
  assert.equal((await run()).ok,true);
  job.user_id='123e4567-e89b-42d3-a456-426614174099';
  inventory.profiles[0].user_id=job.user_id;
  inventory.decisions[0].source_sha256=deletionJobDigest(job);
  assert.equal((await run()).code,'DELETION_JOB_ACCOUNT_UNLINKED');
});
