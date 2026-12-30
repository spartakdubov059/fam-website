import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import sharp from 'sharp';
import {auditPrivateMedia} from '../app/backend/media/media-integrity-audit.mjs';
import {createPendingImageStore} from '../app/backend/media/pending-images.mjs';
import {createS3PendingImageStore} from '../app/backend/media/s3-pending-store.mjs';
import {createYdbListingsRepository} from '../app/backend/repositories/ydb-listings.mjs';
import {createDatabaseActorResolver} from '../app/backend/auth/database-actor.mjs';
import {createMediaApi} from '../app/backend/services/media-api.mjs';
import {createYdbLegacyAccountLinkRepository} from './legacy-account-link-ydb.mjs';
import {createSyntheticProfileStageRepository,prepareSyntheticProfileBatch} from './synthetic-profile-stage-ydb.mjs';
import {mapLegacyProfileAvatarBatch} from './legacy-profile-avatar-media.mjs';
import {createProfileAvatarYdbImporter} from './profile-avatar-ydb-import.mjs';
// Fixed synthetic fixture: no real avatar URL or file.
// Couples account linking with private image reconciliation and a fresh review.
async function run(){
 const issuer='https://synthetic-avatar.invalid',linkedIssuer='https://login.yandex.ru',school='lyceum_3',other='gymnasium_4';
 const owner=`edededed-eded-4ded-8ded-edededed${randomBytes(2).toString('hex')}`;
 const moderator=randomUUID(),outsider=randomUUID();
 const ownerSubject=String(randomBytes(6).readUIntBE(0,6));
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT||'grpc://127.0.0.1:2136/local';
 if(!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint))throw Error('Disposable loopback YDB required');
 const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
 let dir,store,createdSchool=false;
 try{
  await driver.ready();
  const client=query(driver);
  const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  sql.begin=client.begin.bind(client);
  const repo=createYdbListingsRepository(sql),resolveActor=createDatabaseActorResolver(sql);
  const existingSchool=(await sql`SELECT id FROM fam_schools WHERE id = ${school};`)[0];
  assert.ok(existingSchool.length<=1);
  if(!existingSchool.length){
   await sql`INSERT INTO fam_schools (id,name,city) VALUES (${school},'Synthetic school',NULL);`;
   createdSchool=true;
  }
  await sql`UPSERT INTO fam_school_bootstrap_seals (school_id, sealed_at) VALUES (${school}, CurrentUtcTimestamp());`;
  for(const [id,scope,role] of [[owner,school,'student'],[moderator,school,'school_admin'],[outsider,other,'school_admin']]){
   assert.equal((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id = ${id};`)[0].length,0);
   if(id===owner)continue; // Created only by the verified legacy-account link below.
   await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,avatar_url)
      VALUES (${issuer},${id},${id},${scope},${role},true,'');`;
  }
  const targetObjects=new Map();
  const image=await sharp({create:{width:48,height:32,channels:3,background:'#336699'}}).jpeg().toBuffer();
  const legacyKey=`${owner}/avatar_${owner}_synthetic.jpg`;
  const legacyUrl=`https://legacy.invalid/storage/v1/object/public/avatars/${legacyKey}`;
  const legacyProfile={id:owner,school_id:school,role:'student',active:true,first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,
   avatar_url:legacyUrl,person_type:'student',staff_position:null,staff_verification_status:'not_required'};
  assert.equal(prepareSyntheticProfileBatch([legacyProfile]).code,'AVATAR_RECONCILIATION_REQUIRED',
   'an old avatar URL cannot be discarded before its private bytes are reconciled');
  const targetWriter=createPendingImageStore({sharp,bucket:'synthetic-target-private',putObject:async input=>{
   assert.equal(input.ServerSideEncryption,'AES256');assert.equal(input.ContentType,'image/webp');
   targetObjects.set(input.Key,Buffer.from(input.Body));return {created:true};
  }});
  const reconciled=await mapLegacyProfileAvatarBatch([legacyProfile],{
   sourceOrigin:'https://legacy.invalid',migrationAt:'2026-12-04T10:00:00Z',
   readSourceObject:async ref=>{assert.deepEqual(ref,{bucket:'avatars',key:legacyKey,userId:owner});
    return {bytes:Buffer.from(image),contentType:'image/jpeg'};},
   mediaStore:{put:targetWriter.put,get:async key=>Buffer.from(targetObjects.get(key)??[]),
    delete:async key=>targetObjects.delete(key)},
  });
  assert.equal(reconciled.ok,true,JSON.stringify(reconciled));
  assert.equal(reconciled.profiles[0].avatar_url,'');
  assert.equal(reconciled.pending_avatar_media.length,1);
  const targetKey=reconciled.pending_avatar_media[0].image_key;
  const original=targetObjects.get(targetKey),expectedHash=hash(original),expectedSize=original.length;
  assert.equal((await sharp(original).metadata()).format,'webp');
  assert.equal(targetObjects.delete(targetKey),true,'the restore rehearsal starts from an interrupted private copy');
  dir=await mkdtemp(join(tmpdir(),'fam-ru-avatar-rehearsal-'));
  const archivePath=join(dir,'synthetic-avatar.webp');
  await writeFile(archivePath,original,{flag:'wx',mode:0o600});
  store=createS3PendingImageStore({FAM_RU_S3_ENDPOINT:'http://127.0.0.1:9000',FAM_RU_S3_BUCKET:'synthetic-target-private',FAM_RU_S3_ACCESS_KEY_ID:'synthetic-access',FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-secret'},{
   send:async()=>{throw Error('unexpected upload');},
   get:async input=>{
    assert.equal(input.Bucket,'synthetic-target-private');
    const bytes=targetObjects.get(input.Key);
    if(!bytes)throw Error('synthetic object missing');
    return {ContentType:'image/webp',ContentLength:bytes.length,Body:Readable.from([bytes])};
   },
   remove:async()=>{throw Error('unexpected deletion');},
   list:async()=>({Contents:[],IsTruncated:false})
  });
  async function stage(){
   const bytes=await readFile(archivePath);
   if(bytes.length!==expectedSize||hash(bytes)!==expectedHash)throw Error('SYNTHETIC_AVATAR_BYTES_MISMATCH');
   assert.equal((await sharp(bytes,{failOn:'error',limitInputPixels:100000}).metadata()).format,'webp');
   const existing=targetObjects.get(targetKey);
   if(existing&&!existing.equals(bytes))throw Error('SYNTHETIC_AVATAR_TARGET_CONFLICT');
   if(!existing)targetObjects.set(targetKey,Buffer.from(bytes));
   const readback=await store.get(targetKey);
   if(readback.length!==expectedSize||hash(readback)!==expectedHash)throw Error('SYNTHETIC_AVATAR_READBACK_MISMATCH');
  }
  await unlink(archivePath);
  await assert.rejects(stage);
  assert.equal(targetObjects.size,0);
  const corrupt=Buffer.from(original);corrupt[corrupt.length-1]^=1;
  await writeFile(archivePath,corrupt,{flag:'wx',mode:0o600});
  await assert.rejects(stage,/SYNTHETIC_AVATAR_BYTES_MISMATCH/);
  assert.equal(targetObjects.size,0);
  await writeFile(archivePath,original);
  await stage();await stage();assert.equal(targetObjects.size,1);
  targetObjects.set(targetKey,corrupt);
  await assert.rejects(stage,/SYNTHETIC_AVATAR_TARGET_CONFLICT/);
  assert.deepEqual(targetObjects.get(targetKey),corrupt);
  targetObjects.set(targetKey,Buffer.from(original));
  await stage();
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE user_id = ${owner};`)[0].length,0,
   'copied private bytes are not registered while the legacy account is unlinked');
  assert.equal(await resolveActor({issuer:linkedIssuer,subject:ownerSubject}),null,
   'the legacy UUID has no Yandex actor until account ownership is proven');
  const migratedProfile=reconciled.profiles[0];
  const prepared=prepareSyntheticProfileBatch([migratedProfile]);
  assert.equal(prepared.ok,true);
  const profileStage=createSyntheticProfileStageRepository(sql);
  assert.deepEqual(await profileStage.stageBatch([migratedProfile]),{ok:true,code:'SYNTHETIC_BATCH_STAGED',inserted:1,unchanged:0});
  const challengeId=hash(Buffer.from('synthetic-avatar-verified-link:'+owner)),profileVersion=prepared.profiles[0].profile_version;
  await sql`INSERT INTO fam_legacy_migration_challenges
    (challenge_id,user_id,profile_version,issuer,subject,expires_at,consumed)
    VALUES (${challengeId},${owner},${profileVersion},${linkedIssuer},${ownerSubject},
      Unwrap(CurrentUtcTimestamp()+Interval('PT4M')),false);`;
  assert.deepEqual(await createYdbLegacyAccountLinkRepository(sql).linkVerifiedAccount({
   challengeId,legacyUserId:owner,profileVersion,issuer:linkedIssuer,subject:ownerSubject,
  }),{ok:true,code:'LINKED'});
  assert.equal((await resolveActor({issuer:linkedIssuer,subject:ownerSubject})).id,owner,
   'verified linking preserves the original UUID');
  // The profile-media importer is allowed only after the original UUID has been linked.
  const avatarImporter=createProfileAvatarYdbImporter(sql,{mediaStore:{get:async key=>Buffer.from(targetObjects.get(key)??[]),
   delete:async key=>targetObjects.delete(key)}});
  const exportedProfile=Object.fromEntries(['id','school_id','role','first_name','last_name','class_name','city','avatar_url',
   'person_type','staff_position','staff_verification_status'].map(key=>[key,migratedProfile[key]]));
  const imported=await avatarImporter.importBatch({ok:true,code:'LEGACY_PROFILES_EXPORTED',row_count:1,avatar_count:1,
   source_avatar_count:1,avatar_deferred_count:0,
   source_digest:hash(Buffer.from('synthetic profile snapshot')),live_import_authorized:false,
   stage_snapshots:[{profile:exportedProfile,authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:1800000000},
    authorityReviewRequired:false}],avatar_media_manifest_sha256:reconciled.media_manifest_sha256,
   stage_manifest_sha256:hash(JSON.stringify([{profile:exportedProfile,
    authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:1800000000},authorityReviewRequired:false}])),
   pending_avatar_media:reconciled.pending_avatar_media});
  assert.equal(imported.code,'PROFILE_AVATAR_IMPORT_DONE',JSON.stringify(imported));assert.equal(imported.inserted,1);
  const review=(await sql`SELECT id,user_id,school_id,image_key,status,created_at FROM fam_avatar_reviews
    WHERE id = ${reconciled.pending_avatar_media[0].review_id};`)[0][0];
  assert.equal(review.status,'pending');assert.equal(review.user_id,owner);assert.equal(review.image_key,targetKey);
  assert.deepEqual(await repo.createAvatarReview({userId:owner,schoolId:school,imageKey:targetKey}),
    {id:review.id,status:'pending'},'an identical retry returns the existing review');
  assert.equal(await repo.createAvatarReview({userId:owner,schoolId:other,imageKey:targetKey}),null,
    'a different school cannot reuse the review');
  assert.equal((await repo.listPendingAvatarReviews(school)).filter(row=>row.id===review.id).length,1);
  assert.equal((await resolveActor({issuer:linkedIssuer,subject:ownerSubject})).avatar_url,'');
  assert.equal(await repo.isCurrentAvatar(review.id),false);
  assert.equal((await repo.listPendingAvatarReviews(other)).some(row=>row.id===review.id),false);
  const identities=new Map([
   [owner,{issuer:linkedIssuer,subject:ownerSubject}],
   [moderator,{issuer,subject:moderator}],
   [outsider,{issuer,subject:outsider}],
  ]);
  const authenticate=async req=>identities.get(req.headers.authorization)??null;
  const api=createMediaApi({authenticate,resolveActor,repository:repo,pendingImages:store});
  const url='/api/v1/avatars/'+review.id+'/photo';
  const get=id=>api({method:'GET',url,headers:{authorization:id}});
  assert.equal((await get('')).status,401);
  assert.equal((await get(owner)).status,403);
  assert.equal((await get(outsider)).status,403);
  const pending=await get(moderator);
  assert.equal(pending.status,200);assert.equal(hash(pending.body),expectedHash);
  assert.equal(pending.headers['cache-control'],'private, no-store');
  assert.equal(await repo.moderateAvatarReview(review.id,school,outsider,'approved'),false);
  assert.equal(await repo.moderateAvatarReview(review.id,school,owner,'approved'),false);
  assert.equal(await repo.isCurrentAvatar(review.id),false);
  assert.equal(await repo.moderateAvatarReview(review.id,school,moderator,'approved'),true);
  assert.equal((await resolveActor({issuer:linkedIssuer,subject:ownerSubject})).avatar_url,url);
  assert.equal(await repo.isCurrentAvatar(review.id),true);
  assert.equal((await get('')).status,404);
  assert.equal((await get(outsider)).status,404);
  assert.equal((await get(moderator)).status,404);
  const restored=await get(owner);
  assert.equal(restored.status,200);assert.equal(restored.headers['content-type'],'image/webp');
  assert.equal(hash(restored.body),expectedHash);assert.deepEqual(restored.body,original);
  assert.equal((await sharp(restored.body).metadata()).format,'webp');
  // Read actual YDB rows for this synthetic owner in one transaction.
  const scopedSql={begin:fn=>sql.begin(tx=>fn(async(strings,...values)=>{
   const result=await tx(strings,...values);
   return [result[0].filter(row=>row.user_id===owner)];
  }))};
  const audit=await auditPrivateMedia({sql:scopedSql,store,writersStopped:true});
  assert.equal(audit.ok,true,JSON.stringify(audit));
  assert.equal(audit.referenced_objects,1);
  // Simulate interruption after rejection, before the immediate file cleanup.
  const rejectedKey=`pending/${owner}/${randomUUID()}.webp`;
  assert.equal(await repo.registerPendingImage(owner,rejectedKey),true);
  const rejectedReview=await repo.createAvatarReview({userId:owner,schoolId:school,imageKey:rejectedKey});
  assert.ok(rejectedReview?.id);
  assert.equal(await repo.moderateAvatarReview(rejectedReview.id,school,moderator,'rejected'),true);
  await sql`UPDATE fam_pending_media SET created_at=Unwrap(CurrentUtcTimestamp()-Interval('P8D'))
    WHERE object_key=${rejectedKey} AND user_id=${owner};`;
  const claims=await repo.claimExpiredPendingImages(100);
  const claim=claims.find(item=>item.object_key===rejectedKey);
  for(const otherClaim of claims.filter(item=>item.object_key!==rejectedKey))
   await repo.finishPendingImageCleanup(otherClaim.object_key,otherClaim.claim_token,false);
  assert.ok(claim?.claim_token,'rejected review history must not keep its file linked');
  assert.equal(await repo.finishPendingImageCleanup(rejectedKey,claim.claim_token,true),true);
  assert.equal((await sql`SELECT status FROM fam_avatar_reviews WHERE id=${rejectedReview.id};`)[0][0].status,'rejected');
  targetObjects.delete(targetKey);
  assert.equal((await get(owner)).status,404);
  console.log('YDB_SYNTHETIC_AVATAR_REHEARSAL_PASS: private copy, verified legacy UUID link before media registration, fresh review, corruption refusal, no auto-approval, school and owner access');
 }finally{
  store?.close();
  try{
   if(createdSchool)await query(driver)`DELETE FROM fam_schools WHERE id = 'lyceum_3';`;
   if(dir)await rm(dir,{recursive:true,force:true});
  }finally{await driver.close();}
 }
}
await run();
