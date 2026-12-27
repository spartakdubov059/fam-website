import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {legacyAvatarQueueDigest,mapLegacyAvatarQueueWithMedia} from './avatar-review-migration.mjs';
import {createPostgresAvatarQueueReader,exportLegacyAvatarQueue} from './avatar-queue-source-export.mjs';
import {createAvatarReviewYdbImporter} from './avatar-review-ydb-import.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const school=`synthetic-avatar-review-${randomUUID()}`;
const owner=randomUUID();
const reviewer=randomUUID();
const request=randomUUID();
const imagePath=`${owner}/avatar_${owner}_synthetic-review.jpg`;
const createdAt='2026-11-24T11:00:00.123456Z';
const sourceRow={id:request,user_id:owner,image_path:imagePath,status:'processing',attempts:2,
  next_attempt_at:'2026-11-24T11:05:00Z',locked_until:'2026-11-24T11:06:00Z',last_reason_code:'provider_retry',
  last_reason:'synthetic only',created_at:createdAt,updated_at:'2026-11-24T11:01:00Z'};
const sourceBytes=Buffer.from('synthetic avatar bytes; no personal data');
const targetBytes=Buffer.from('synthetic private webp bytes');
const idempotency=hash(`fam-ru-avatar-review-v1:${request}`).slice(0,32);
const imageId=`${idempotency.slice(0,8)}-${idempotency.slice(8,12)}-4${idempotency.slice(13,16)}-8${idempotency.slice(17,20)}-${idempotency.slice(20,32)}`;
const imageKey=`pending/${owner}/${imageId}.webp`;
const reviewManifest=[{queue_id:request,source_sha256:legacyAvatarQueueDigest(sourceRow),decision:'retain',reason_code:null,
  reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}];
// PostgreSQL projection is exercised against a real disposable database in
// integration-avatar-queue-postgres; this fixture connects its shape to YDB.
const sourcePool={async connect(){return {async query(sql,args){
  if(sql.includes('FROM private.avatar_image_moderation_queue'))return {rows:args[0]===null?[sourceRow]:[]};
  if(sql.startsWith('SELECT id,school_id'))return {rows:[{id:owner,school_id:school,pending_avatar_request_id:request}]};
  return {rows:[]};
},release(){}};}};
const exported=await exportLegacyAvatarQueue({
  snapshotReader:createPostgresAvatarQueueReader(sourcePool),reviewManifest,
  readSourceObject:async ref=>{assert.deepEqual(ref,{bucket:'avatars-pending',key:imagePath,userId:owner});
    return {bytes:Buffer.from(sourceBytes),contentType:'image/jpeg'};},
  mediaStore:{put:async input=>{assert.equal(input.sourceSha256,hash(sourceBytes));return {key:imageKey,contentType:'image/webp',
    bytes:targetBytes.length,sha256:hash(targetBytes),sourceSha256:input.sourceSha256,created:true};},
    get:async()=>Buffer.from(targetBytes),delete:async()=>{}},
});
assert.equal(exported.ok,true,JSON.stringify(exported));
const mapped=exported.mapping;

async function run(){
  const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT??'grpc://127.0.0.1:2136/local';
  if(!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint))throw Error('Loopback YDB only');
  const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});let sql,connected=false,reserved=false;
  try{
    await driver.ready();connected=true;
    const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
    sql.begin=client.begin.bind(client);
    if((await sql`SELECT id FROM fam_avatar_reviews WHERE id=${request} LIMIT 1;`)[0].length
        ||(await sql`SELECT object_key FROM fam_pending_media WHERE object_key=${imageKey} LIMIT 1;`)[0].length
        ||(await sql`SELECT user_id FROM fam_user_profiles WHERE user_id IN (${owner},${reviewer}) LIMIT 2;`)[0].length)
      throw new Error('synthetic avatar review fixture collision; refusing to alter existing rows');
    reserved=true;
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES ('https://synthetic-avatar-review.invalid',${owner},${owner},${school},'student',true);`;
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES ('https://synthetic-avatar-review.invalid',${reviewer},${reviewer},${school},'school_admin',true);`;
    const importer=createAvatarReviewYdbImporter(sql,{mediaStore:{delete:async()=>{}}});
    const excludedId=randomUUID();
    const excludedRow={...sourceRow,id:excludedId,status:'superseded'};
    const excluded=await mapLegacyAvatarQueueWithMedia([excludedRow],{
      profiles:[{id:owner,school_id:school,pending_avatar_request_id:request}],
      reviewManifest:[{queue_id:excludedId,source_sha256:legacyAvatarQueueDigest(excludedRow),
        decision:'exclude',reason_code:'stale_not_current',reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}],
    });
    assert.equal(excluded.ok,true,JSON.stringify(excluded));
    const exclusionResult=await importer.importBatch(excluded);
    assert.equal(exclusionResult.code,'AVATAR_REVIEW_BATCH_IMPORTED',JSON.stringify(exclusionResult));
    assert.equal(exclusionResult.excluded,1);assert.equal(exclusionResult.inserted,0);
    assert.equal((await sql`SELECT id FROM fam_avatar_reviews WHERE id=${excludedId};`)[0].length,0);
    // Cross the transaction boundary using reviewed, stale synthetic requests.
    const oldRows=Array.from({length:501},()=>({...sourceRow,id:randomUUID(),status:'superseded'}));
    const oldMapping=await mapLegacyAvatarQueueWithMedia(oldRows,{
      profiles:[{id:owner,school_id:school,pending_avatar_request_id:request}],
      reviewManifest:oldRows.map(row=>({queue_id:row.id,source_sha256:legacyAvatarQueueDigest(row),
        decision:'exclude',reason_code:'stale_not_current',reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'})),
    });
    assert.equal(oldMapping.ok,true,JSON.stringify(oldMapping));
    const batched=await importer.importBatch(oldMapping);
    assert.equal(batched.ok,true,JSON.stringify(batched));assert.equal(batched.excluded,501);
    assert.equal((await importer.importBatch(oldMapping)).excluded,501);
    const firstImport=await importer.importBatch(mapped);
    assert.equal(firstImport.code,'AVATAR_REVIEW_BATCH_IMPORTED',JSON.stringify(firstImport));
    assert.equal((await importer.importBatch(mapped)).code,'AVATAR_REVIEW_BATCH_IMPORTED');
    const review=(await sql`SELECT id,user_id,school_id,image_key,status,reviewed_by,reviewed_at,
      created_at=CAST(${createdAt} AS Timestamp) AS exact_created FROM fam_avatar_reviews WHERE id=${request};`)[0];
    assert.deepEqual(review,[{id:request,user_id:owner,school_id:school,image_key:imageKey,status:'pending',
      reviewed_by:'',reviewed_at:null,exact_created:true}]);
    const media=(await sql`SELECT user_id,status,claim_token FROM fam_pending_media WHERE object_key=${imageKey};`)[0];
    assert.deepEqual(media,[{user_id:owner,status:'linked',claim_token:''}]);
    console.log('SYNTHETIC_AVATAR_REVIEW_YDB_IMPORT_PASS: private media linked atomically, fresh human review required, exact retry preserved');
  }finally{
    if(connected&&reserved)await sql.begin(async tx=>{
      await tx`DELETE FROM fam_avatar_reviews WHERE id=${request};`;
      await tx`DELETE FROM fam_pending_media WHERE object_key=${imageKey};`;
      await tx`DELETE FROM fam_user_profiles WHERE user_id IN (${owner},${reviewer});`;
    });
    await driver.close();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
