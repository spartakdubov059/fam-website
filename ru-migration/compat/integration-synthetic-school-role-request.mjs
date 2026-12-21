import assert from 'node:assert/strict';
import {createHash,randomUUID,randomInt} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacySchoolRoleRequests} from './school-role-request-source-export.mjs';
import {createSchoolRoleRequestYdbImporter} from './school-role-request-ydb-import.mjs';

const userId=randomUUID(),adminId=randomUUID(),oldId=randomUUID(),currentId=randomUUID();
const schoolId=`synthetic-role-history-${randomUUID()}`,issuer='https://login.yandex.ru';
const subject=String(randomInt(100000000,999999999)),adminSubject=String(randomInt(100000000,999999999));
const profiles=[{user_id:userId,issuer,subject,school_id:schoolId},{user_id:adminId,issuer,subject:adminSubject,school_id:schoolId}];
const source=[
  {id:oldId,user_id:userId,school_id:schoolId,applicant_note:'Участник Ученического совета',status:'rejected',created_at:'2026-11-20T10:00:00.123456Z',
    review_started_by:adminId,review_started_at:'2026-11-20T11:00:00Z',reviewed_by:adminId,reviewed_at:'2026-11-20T12:00:00Z',review_note:'Synthetic review history'},
  {id:currentId,user_id:userId,school_id:schoolId,applicant_note:'Администратор',status:'pending',created_at:'2026-11-21T10:00:00Z',
    review_started_by:null,review_started_at:null,reviewed_by:null,reviewed_at:null,review_note:null},
];
const sourceRequests=source.map(({review_note,...row})=>row).sort((a,b)=>a.id.localeCompare(b.id));
const sourceProfiles=profiles.map(({user_id,school_id})=>({id:user_id,school_id})).sort((a,b)=>a.id.localeCompare(b.id));
const sourceSnapshotDigest=createHash('sha256')
  .update(JSON.stringify(['fam-ru-school-role-requests-v1',[sourceRequests,sourceProfiles]])).digest('hex');
const snapshotReader={async readSnapshot(){return {ok:true,requests:sourceRequests,profiles:sourceProfiles,snapshotDigest:sourceSnapshotDigest};}};
const exported=await exportLegacySchoolRoleRequests({snapshotReader,linkedProfiles:profiles});
assert.equal(exported.ok,true,JSON.stringify(exported));
const mapped=exported.mapping;
const driver=new Driver(`grpc://127.0.0.1:${process.env.FAM_RU_SYNTHETIC_YDB_PORT??2136}/local`,{'ydb.sdk.enable_discovery':false});let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${subject},${userId},${schoolId},'student',true);`;
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${adminSubject},${adminId},${schoolId},'school_admin',true);`;
  });
  const importer=createSchoolRoleRequestYdbImporter(sql,{batchSize:1});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SCHOOL_ROLE_REQUEST_BATCH_IMPORTED',requests_inserted:1,requests_unchanged:0,history_inserted:4,history_unchanged:0,source_request_count:2,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SCHOOL_ROLE_REQUEST_BATCH_IMPORTED',requests_inserted:0,requests_unchanged:1,history_inserted:0,history_unchanged:4,source_request_count:2,live_import_authorized:false});
  const latest=(await sql`SELECT request_id,requested_role,status,review_note FROM fam_school_role_requests WHERE issuer=${issuer} AND subject=${subject};`)[0];
  assert.deepEqual(latest,[{request_id:currentId,requested_role:'school_admin',status:'pending',review_note:null}]);
  const note=(await sql`SELECT review_note FROM fam_school_role_request_audit WHERE request_id=${oldId} AND action='rejected';`)[0];
  assert.deepEqual(note,[{review_note:null}], 'free-form historical review notes are intentionally excluded from migration');
  const role=(await sql`SELECT role FROM fam_user_profiles WHERE user_id=${userId};`)[0];assert.equal(role[0].role,'student');
  console.log('YDB_SYNTHETIC_SCHOOL_ROLE_REQUEST_PASS: request timeline, free-form note excluded, latest request, replay idempotency; profile role unchanged');
}finally{
  if(connected)await sql.begin(async tx=>{
    await tx`DELETE FROM fam_school_role_request_audit WHERE request_id IN (${oldId},${currentId});`;
    await tx`DELETE FROM fam_school_role_requests WHERE issuer=${issuer} AND subject=${subject};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject IN (${subject},${adminSubject});`;
  });
  await driver.close();
}
