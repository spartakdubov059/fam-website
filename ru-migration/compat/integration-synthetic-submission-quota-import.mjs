import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacySubmissionQuotas} from './submission-quota-source-export.mjs';
import {mapLegacySubmissionQuotas} from './submission-quota-migration.mjs';
import {createSubmissionQuotaYdbImporter} from './submission-quota-ydb-import.mjs';

const issuer='https://synthetic-quota.invalid',school='lyceum_3';
const users=['edededed-eded-4ded-8ded-edededed0401','edededed-eded-4ded-8ded-edededed0402','edededed-eded-4ded-8ded-edededed0403'];
const sourceNow=Date.now();
const windowStartedAt=new Date(sourceNow-5_000).toISOString().replace(/\.(\d{3})Z$/,(_match,millis)=>`.${millis}456Z`);
const lastMessageAt=new Date(sourceNow-1_000).toISOString().replace(/\.(\d{3})Z$/,(_match,millis)=>`.${millis}789Z`);
const driver=new Driver(`grpc://127.0.0.1:${process.env.FAM_RU_SYNTHETIC_YDB_PORT??2136}/local`,{'ydb.sdk.enable_discovery':false});
let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    for(const userId of users)await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${userId},${userId},${school},'student',true);`;
    await tx`INSERT INTO fam_submission_quotas (user_id,action,window_start,submission_count)
      VALUES (${users[2]},'listing',Unwrap(CAST(${windowStartedAt} AS Timestamp)),Unwrap(CAST(4 AS Uint32)));`;
  });
  const importer=createSubmissionQuotaYdbImporter(sql,{batchSize:1});
  const sourceRows=[
    {user_id:users[0],kind:'listing',window_started_at:windowStartedAt,submission_count:6},
    {user_id:users[0],kind:'message',window_started_at:windowStartedAt,submission_count:9},
  ];
  const profiles=users.slice(0,1).map(user_id=>({id:user_id,school_id:school}));
  const linkedProfiles=users.slice(0,1).map(user_id=>({source_user_id:user_id,user_id,issuer,subject:user_id,school_id:school}));
  const messageLimitRows=[
    {user_id:users[0],last_sent_at:lastMessageAt,count_last_minute:8},
  ];
  const snapshotData=[sourceRows,messageLimitRows,profiles];
  const snapshot={ok:true,sourceRows,messageLimitRows,profiles,
    snapshotDigest:createHash('sha256').update(JSON.stringify(['fam-ru-submission-quota-snapshot-v1',snapshotData])).digest('hex')};
  const exported=await exportLegacySubmissionQuotas({snapshotReader:{readSnapshot:async()=>snapshot},linkedProfiles,now:sourceNow});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  const mapped=exported.mapping;
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SUBMISSION_QUOTA_BATCH_IMPORTED',
    inserted:2,unchanged:0,expired_rows_omitted:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SUBMISSION_QUOTA_BATCH_IMPORTED',
    inserted:0,unchanged:2,expired_rows_omitted:0,live_import_authorized:false});
  const restored=(await sql`SELECT action,submission_count,
      window_start=CAST(${windowStartedAt} AS Timestamp) AS exact_content_window,
      window_start=CAST(${lastMessageAt} AS Timestamp) AS exact_message_activity
    FROM fam_submission_quotas WHERE user_id=${users[0]} ORDER BY action;`)[0];
  assert.deepEqual(restored.map(row=>[row.action,Number(row.submission_count),row.exact_content_window,row.exact_message_activity]),[
    ['listing',6,true,false],['message',9,false,true],
  ],'active exhausted quotas and original microsecond window must round-trip exactly');

  const conflictMapped=mapLegacySubmissionQuotas([
    {user_id:users[1],kind:'listing',window_started_at:windowStartedAt,submission_count:5},
    {user_id:users[2],kind:'listing',window_started_at:windowStartedAt,submission_count:2},
  ],{now:sourceNow});
  assert.equal(conflictMapped.ok,true,JSON.stringify(conflictMapped));
  assert.equal((await createSubmissionQuotaYdbImporter(sql).importBatch(conflictMapped)).code,'SUBMISSION_QUOTA_TARGET_CONFLICT');
  assert.equal((await sql`SELECT action FROM fam_submission_quotas WHERE user_id=${users[1]};`)[0].length,0,
    'the earlier inserted row in the failed multi-user transaction must roll back');
  const preservedConflict=(await sql`SELECT submission_count FROM fam_submission_quotas WHERE user_id=${users[2]} AND action='listing';`)[0];
  assert.deepEqual(preservedConflict.map(row=>Number(row.submission_count)),[4],
    'a conflicting target counter is never overwritten or reduced');
  console.log('YDB_SYNTHETIC_SUBMISSION_QUOTA_IMPORT_PASS: active limit-exhausted counts, source message/content quota reconciliation, exact microsecond windows, idempotent replay, conflict refusal and whole-batch rollback');
}finally{
  try{
    if(connected)await sql.begin(async tx=>{
      for(const userId of users){
        await tx`DELETE FROM fam_submission_quotas WHERE user_id=${userId};`;
        await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${userId};`;
      }
    });
  }finally{await driver.close();}
}
