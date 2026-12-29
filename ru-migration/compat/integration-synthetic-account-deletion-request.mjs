import assert from 'node:assert/strict';
import {createHash,randomUUID,randomInt} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacyAccountDeletionRequests,legacyAccountDeletionRequestReviewDigest} from './account-deletion-request-source-export.mjs';
import {createAccountDeletionRequestYdbImporter} from './account-deletion-request-ydb-import.mjs';

const requester=randomUUID(),target=randomUUID(),reviewer=randomUUID(),pendingId=randomUUID(),closedId=randomUUID(),orphanHistoryId=randomUUID();
const school=`synthetic-deletion-${randomUUID()}`,issuer='https://login.yandex.ru';
const source=[
  {id:pendingId,school_id:school,requester_id:requester,target_id:target,target_role:'student',reason_code:'other',reason:'Synthetic reason with sufficient detail',
    status:'pending',reviewer_id:null,reviewed_at:null,review_note:null,created_at:'2026-11-20T10:00:00.123456Z'},
  {id:closedId,school_id:school,requester_id:requester,target_id:target,target_role:'student',reason_code:'spam',reason:'Synthetic historical reason with sufficient detail',
    status:'rejected',reviewer_id:reviewer,reviewed_at:'2026-11-20T11:00:00Z',review_note:'Synthetic review note',created_at:'2026-11-19T10:00:00Z'},
  {id:orphanHistoryId,school_id:school,requester_id:null,target_id:null,target_role:'student',reason_code:'other',reason:'Synthetic terminal history after account deletion',
    status:'cancelled',reviewer_id:reviewer,reviewed_at:'2026-11-20T12:00:00Z',review_note:'Synthetic orphan review',created_at:'2026-11-18T10:00:00Z'},
].sort((a,b)=>a.id.localeCompare(b.id));
const snapshotProfiles=[requester,target,reviewer].map(id=>({id,school_id:school})).sort((a,b)=>a.id.localeCompare(b.id));
const snapshotDigest=createHash('sha256').update(JSON.stringify(['fam-ru-account-deletion-request-snapshot-v1',source,snapshotProfiles])).digest('hex');
const exported=await exportLegacyAccountDeletionRequests({deletionInventoryReader:{readSnapshot:async digest=>({request_snapshot_digest:digest,jobs:[],profiles:[],decisions:[]})},snapshotReader:{readSnapshot:async()=>({ok:true,requests:source,profiles:snapshotProfiles,snapshotDigest})},
  linkedProfiles:[requester,target,reviewer].map(user_id=>({source_user_id:user_id,user_id,issuer,subject:`synthetic-${user_id}`,school_id:school})),
  reviewManifest:source.map(row=>({source_id:row.id,source_sha256:legacyAccountDeletionRequestReviewDigest(row),decision:'approved'}))});
const mapped=exported.mapping;assert.equal(exported.ok,true,JSON.stringify(exported));
const driver=new Driver(`grpc://127.0.0.1:${process.env.FAM_RU_SYNTHETIC_YDB_PORT??2136}/local`,{'ydb.sdk.enable_discovery':false});let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${String(randomInt(100000000,999999999))},${requester},${school},'council_member',true);`;
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${String(randomInt(100000000,999999999))},${target},${school},'student',true);`;
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${String(randomInt(100000000,999999999))},${reviewer},${school},'school_admin',true);`;
  });
  const importer=createAccountDeletionRequestYdbImporter(sql);
  const expected={ok:true,code:'DELETION_REQUEST_BATCH_IMPORTED',inserted:3,unchanged:0,open_inserted:1,open_unchanged:0,live_import_authorized:false};
  const lastIndex=mapped.rows.length-1;
  const interrupted={...mapped,rows:mapped.rows.map((row,index)=>index===lastIndex?{...row,requester_id:randomUUID()}:row)};
  const interruptedResult=await importer.importBatch(interrupted);
  assert.deepEqual(interruptedResult,{ok:false,code:'DELETION_REQUEST_TARGET_PROFILE_MISSING_OR_CONFLICT',live_import_authorized:false});
  const afterRollback=(await sql`SELECT request_id FROM fam_account_deletion_requests
    WHERE request_id IN (${pendingId},${closedId},${orphanHistoryId});`)[0];
  assert.deepEqual(afterRollback,[],'rows inserted before the injected failure must roll back');
  const openAfterRollback=(await sql`SELECT request_id FROM fam_account_deletion_open WHERE target_id=${target};`)[0];
  assert.deepEqual(openAfterRollback,[],'open lock must not survive the failed batch');
  assert.deepEqual(await createAccountDeletionRequestYdbImporter(sql,{batchSize:1}).importBatch(mapped),expected);
  assert.deepEqual(await importer.importBatch(mapped),{...expected,inserted:0,unchanged:3,open_inserted:0,open_unchanged:1});
  const request=(await sql`SELECT request_id,status,review_note FROM fam_account_deletion_requests WHERE request_id=${closedId};`)[0];
  assert.deepEqual(request,[{request_id:closedId,status:'rejected',review_note:'Synthetic review note'}]);
  const deletedActors=(await sql`SELECT request_id,status,requester_id,target_id FROM fam_account_deletion_requests WHERE request_id=${orphanHistoryId};`)[0];
  assert.deepEqual(deletedActors,[{request_id:orphanHistoryId,status:'cancelled',requester_id:null,target_id:null}]);
  const open=(await sql`SELECT request_id,school_id FROM fam_account_deletion_open WHERE target_id=${target};`)[0];
  assert.deepEqual(open,[{request_id:pendingId,school_id:school}]);
  const profile=(await sql`SELECT active FROM fam_user_profiles WHERE user_id=${target};`)[0];assert.equal(profile[0].active,true);
  const jobs=(await sql`SELECT user_id FROM fam_account_deletion_jobs WHERE user_id=${target};`)[0];assert.equal(jobs.length,0);
  console.log('YDB_SYNTHETIC_DELETION_REQUEST_PASS: request state and review preserved, pending key rebuilt; account stays active and no deletion job created');
}finally{
  if(connected)await sql.begin(async tx=>{
    await tx`DELETE FROM fam_account_deletion_open WHERE target_id=${target};`;
    await tx`DELETE FROM fam_account_deletion_requests WHERE request_id IN (${pendingId},${closedId},${orphanHistoryId});`;
    await tx`DELETE FROM fam_user_profiles WHERE school_id=${school};`;
  });
  await driver.close();
}
