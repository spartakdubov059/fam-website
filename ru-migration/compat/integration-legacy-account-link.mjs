import assert from 'node:assert/strict';
import {randomBytes,generateKeyPairSync,sign} from 'node:crypto';
import {createLegacyAuthorityReceiptVerifier} from '../app/backend/services/legacy-authority-receipt.mjs';
import {createHash} from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createDatabaseActorResolver } from '../app/backend/auth/database-actor.mjs';
import { createYdbLegacyAccountLinkRepository } from './legacy-account-link-ydb.mjs';
import { createLegacyProfileStageRepository, createSyntheticProfileStageRepository, prepareSyntheticProfileBatch,
 stageLegacyProfileExport } from './synthetic-profile-stage-ydb.mjs';
import {exportLegacyProfiles} from './legacy-profile-source-export.mjs';
async function main(){
 let cleanupSchools;
 const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT||'grpc://127.0.0.1:2136/local';
 if(!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint))throw Error('Disposable loopback YDB required');
 const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
 try{
  await driver.ready();
  const client=query(driver);
  const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  sql.begin=client.begin.bind(client);
  const repository=createYdbLegacyAccountLinkRepository(sql);
  const fixtureSchools=['lyceum_3','reviewed-school-id'];
  const collisions=(await sql`SELECT id FROM fam_schools WHERE id IN (${fixtureSchools[0]}, ${fixtureSchools[1]});`)[0];
  assert.equal(collisions.length,0,'synthetic school fixture collision');
  // The seal must never be enough to authorize a missing catalogue entry.
  await sql`INSERT INTO fam_schools (id,name,city) VALUES ('lyceum_3','Synthetic school',NULL);`;
  cleanupSchools=async()=>{ for(const id of fixtureSchools) await sql`DELETE FROM fam_schools WHERE id=${id};`; };
  await sql`UPSERT INTO fam_school_bootstrap_seals (school_id, sealed_at) VALUES ('lyceum_3', CurrentUtcTimestamp());`;
  const issuer='https://login.yandex.ru',versions=new Map();
  const syntheticId=()=>`edededed-eded-4ded-8ded-edededed${randomBytes(2).toString('hex')}`;
  const ids=Array.from({length:4},syntheticId);
  const subjects=Array.from({length:5},()=>String(randomBytes(6).readUIntBE(0,6)));
  const challenges=Array.from({length:6},()=>randomBytes(32).toString('hex'));
  const seedProfile=async(id,ready=true,active=true)=>{
   const prepared=prepareSyntheticProfileBatch([{id,school_id:'lyceum_3',role:'student',active,first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required'}]);
   assert.equal(prepared.ok,true);
   const version=prepared.profiles[0].profile_version;
   versions.set(id,version);
   await sql`INSERT INTO fam_legacy_migration_profiles (user_id, profile_version, ready, link_eligible, school_id, role, active, first_name, last_name, class_name, person_type, staff_verification_status)
    VALUES (${id}, ${version}, ${ready}, ${active}, 'lyceum_3', 'student', ${active}, 'Synthetic', 'Migration', '7А', 'student', 'not_required');`;
  };
  const seedChallenge=async(challengeId,userId,subject,expired=false)=>{
   const version=versions.get(userId);assert.ok(version);
   if(expired)await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id, user_id, profile_version, issuer, subject, expires_at, consumed)
     VALUES (${challengeId}, ${userId}, ${version}, ${issuer}, ${subject}, Unwrap(CurrentUtcTimestamp() - Interval('PT1M')), false);`;
   else await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id, user_id, profile_version, issuer, subject, expires_at, consumed)
     VALUES (${challengeId}, ${userId}, ${version}, ${issuer}, ${subject}, Unwrap(CurrentUtcTimestamp() + Interval('PT4M')), false);`;
  };
  const input=(i,j,k)=>({challengeId:challenges[k],legacyUserId:ids[i],profileVersion:versions.get(ids[i]),issuer,subject:subjects[j]});
  const fail={ok:false,code:'LINK_UNAVAILABLE'},success={ok:true,code:'LINKED'};
  await seedProfile(ids[0]);await seedChallenge(challenges[0],ids[0],subjects[0]);
  assert.deepEqual(await repository.linkVerifiedAccount({...input(0,0,0),subject:subjects[4]}),fail);
  assert.deepEqual(await repository.linkVerifiedAccount({...input(0,0,0),profileVersion:'e'.repeat(64)}),fail);
  assert.deepEqual(await repository.linkVerifiedAccount(input(0,0,0)),success);
  assert.deepEqual(await repository.linkVerifiedAccount(input(0,0,0)),fail);
  const actor=await createDatabaseActorResolver(sql)({issuer,subject:subjects[0]});
  assert.equal(actor.id,ids[0]);assert.equal(actor.school_id,'lyceum_3');assert.equal(actor.role,'student');
  assert.equal(actor.class_name,'7А');assert.equal(actor.avatar_url,null);
  await seedProfile(ids[1]);await seedChallenge(challenges[1],ids[1],subjects[0]);
  assert.deepEqual(await repository.linkVerifiedAccount(input(1,0,1)),fail,'existing identity must not be overwritten');
  await seedChallenge(challenges[2],ids[1],subjects[1],true);
  assert.deepEqual(await repository.linkVerifiedAccount(input(1,1,2)),fail,'expired challenge must not be usable');
  await seedProfile(ids[2]);await seedChallenge(challenges[3],ids[2],subjects[2]);await seedChallenge(challenges[4],ids[2],subjects[3]);
  const race=await Promise.all([repository.linkVerifiedAccount(input(2,2,3)),repository.linkVerifiedAccount(input(2,3,4))]);
  assert.equal(race.filter(x=>x.ok).length,1,'one legacy UUID can be linked only once');
  const linked=await sql`SELECT user_id FROM fam_user_profiles WHERE user_id = ${ids[2]};`;
  assert.equal(linked[0].length,1);
  await seedProfile(ids[3]);await seedChallenge(challenges[5],ids[3],subjects[4]);
  const failingSql=(...args)=>sql(...args);
  failingSql.begin=callback=>sql.begin(tx=>callback((strings,...values)=>{
   if(strings.join(' ').includes('UPDATE fam_legacy_migration_challenges'))throw Error('synthetic transaction failure');
   return tx(strings,...values);
  }));
  assert.deepEqual(await createYdbLegacyAccountLinkRepository(failingSql).linkVerifiedAccount(input(3,4,5)),fail);
  const afterProfile=await sql`SELECT user_id FROM fam_user_profiles WHERE user_id = ${ids[3]};`;
  const afterLedger=await sql`SELECT user_id FROM fam_legacy_migration_links WHERE user_id = ${ids[3]};`;
  const afterStage=await sql`SELECT ready FROM fam_legacy_migration_profiles WHERE user_id = ${ids[3]};`;
  const afterChallenge=await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id = ${challenges[5]};`;
  assert.equal(afterProfile[0].length,0);assert.equal(afterLedger[0].length,0);
  assert.equal(afterStage[0][0].ready,true);assert.equal(afterChallenge[0][0].consumed,false);
  assert.deepEqual(await repository.linkVerifiedAccount(input(3,4,5)),success,'rolled-back request can be retried');
  // Two different legacy accounts competing for the same provider identity.
  const extraIds=Array.from({length:7},syntheticId);
  const extraSubjects=Array.from({length:6},()=>String(randomBytes(6).readUIntBE(0,6)));
  const extraChallenges=Array.from({length:7},()=>randomBytes(32).toString('hex'));
  const bind=(i,j,k)=>({challengeId:extraChallenges[k],legacyUserId:extraIds[i],profileVersion:versions.get(extraIds[i]),issuer,subject:extraSubjects[j]});
  await seedProfile(extraIds[0]);await seedProfile(extraIds[1]);
  await seedChallenge(extraChallenges[0],extraIds[0],extraSubjects[0]);
  await seedChallenge(extraChallenges[1],extraIds[1],extraSubjects[0]);
  const identityRace=await Promise.all([repository.linkVerifiedAccount(bind(0,0,0)),repository.linkVerifiedAccount(bind(1,0,1))]);
  assert.equal(identityRace.filter(x=>x.ok).length,1,'one provider identity cannot claim two accounts');
  const winner=await createDatabaseActorResolver(sql)({issuer,subject:extraSubjects[0]});
  assert.equal(winner.id,extraIds[identityRace[0].ok?0:1]);
  const loser=identityRace[0].ok?1:0;
  const loserStage=await sql`SELECT ready FROM fam_legacy_migration_profiles WHERE user_id = ${extraIds[loser]};`;
  const loserProof=await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id = ${extraChallenges[loser]};`;
  assert.equal(loserStage[0][0].ready,true);assert.equal(loserProof[0][0].consumed,false);
  await seedProfile(extraIds[2],true,false);
  await seedChallenge(extraChallenges[2],extraIds[2],extraSubjects[1]);
  assert.deepEqual(await repository.linkVerifiedAccount(bind(2,1,2)),fail,'inactive account must remain inactive');
  assert.equal(await createDatabaseActorResolver(sql)({issuer,subject:extraSubjects[1]}),null);
  await seedProfile(extraIds[3]);
  await seedChallenge(extraChallenges[3],extraIds[3],extraSubjects[2]);
  await sql`INSERT INTO fam_account_suspension_open (target_id, school_id, suspension_id, created_at)
    VALUES (${extraIds[3]}, 'lyceum_3', 'synthetic-migration-suspension', CurrentUtcTimestamp());`;
  assert.deepEqual(await repository.linkVerifiedAccount(bind(3,2,3)),fail,'open suspension blocks account linking');
  assert.equal(await createDatabaseActorResolver(sql)({issuer,subject:extraSubjects[2]}),null);
  const deletionGuards=[
    {id:extraIds[4],subject:extraSubjects[3],challenge:extraChallenges[4],request:'synthetic-migration-deletion-pending',status:'pending'},
    {id:extraIds[5],subject:extraSubjects[4],challenge:extraChallenges[5],request:'synthetic-migration-deletion-processing',status:'processing'},
  ];
  for(const guard of deletionGuards){
    await seedProfile(guard.id);await seedChallenge(guard.challenge,guard.id,guard.subject);
    await sql`INSERT INTO fam_account_deletion_requests (request_id,school_id,requester_id,target_id,target_role,reason_code,reason,status,created_at)
      VALUES (${guard.request},'lyceum_3','synthetic-migration-admin',${guard.id},'student','other','synthetic:reason',${guard.status},CurrentUtcTimestamp());`;
    assert.deepEqual(await repository.linkVerifiedAccount({challengeId:guard.challenge,legacyUserId:guard.id,profileVersion:versions.get(guard.id),issuer,subject:guard.subject}),fail,`${guard.status} deletion request blocks account linking`);
    assert.equal((await sql`SELECT ready FROM fam_legacy_migration_profiles WHERE user_id = ${guard.id};`)[0][0].ready,true);
    assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id = ${guard.challenge};`)[0][0].consumed,false);
    assert.equal(await createDatabaseActorResolver(sql)({issuer,subject:guard.subject}),null);
  }
  await seedProfile(extraIds[6]);await seedChallenge(extraChallenges[6],extraIds[6],extraSubjects[5]);
  await sql`INSERT INTO fam_account_deletion_open (target_id,request_id,school_id,created_at)
    VALUES (${extraIds[6]},'synthetic-orphaned-deletion-open','lyceum_3',CurrentUtcTimestamp());`;
  assert.deepEqual(await repository.linkVerifiedAccount(bind(6,5,6)),fail,'open deletion index blocks account linking even without a matching request row');
  assert.equal((await sql`SELECT ready FROM fam_legacy_migration_profiles WHERE user_id = ${extraIds[6]};`)[0][0].ready,true);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id = ${extraChallenges[6]};`)[0][0].consumed,false);
  assert.equal(await createDatabaseActorResolver(sql)({issuer,subject:extraSubjects[5]}),null);
  await stageIntegration(sql,repository,issuer,success,createDatabaseActorResolver);
  console.log('YDB_SYNTHETIC_LEGACY_EXTRA_GUARDS_PASS');
  console.log('YDB_SYNTHETIC_LEGACY_LINK_PASS: UUID preserved, replay and collisions blocked, one concurrent winner, full transaction rollback and retry');
 }finally{try{await cleanupSchools?.();}finally{await driver.close();}}
}
async function stageIntegration(sql,repository,issuer,success,createDatabaseActorResolver){
  const fail={ok:false,code:'LINK_UNAVAILABLE'};
  const stage=createSyntheticProfileStageRepository(sql);
  const fixture=(id,active=true)=>({id,school_id:'lyceum_3',role:'student',active,first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,avatar_url:'',person_type:'student',staff_position:null,staff_verification_status:'not_required'});
  const a=fixture('edededed-eded-4ded-8ded-edededed0010');
  const b=fixture('edededed-eded-4ded-8ded-edededed0011',false);
  const c=fixture('edededed-eded-4ded-8ded-edededed0012');
  const d=fixture('edededed-eded-4ded-8ded-edededed0013');
  const ok=(inserted,unchanged)=>({ok:true,code:'SYNTHETIC_BATCH_STAGED',inserted,unchanged});
  assert.deepEqual(await stage.stageBatch([a,b]),ok(2,0));
  assert.deepEqual(await stage.stageBatch([b,a]),ok(0,2));
  const inactive=await sql`SELECT active, ready, avatar_url, city FROM fam_legacy_migration_profiles WHERE user_id = ${b.id};`;
  assert.equal(inactive[0][0].active,false);assert.equal(inactive[0][0].ready,false);
  assert.equal(inactive[0][0].avatar_url,'');assert.equal(inactive[0][0].city,null);
  assert.deepEqual(await stage.stageBatch([c,{...a,role:'school_admin'}]),{ok:false,code:'STAGING_CONFLICT'});
  assert.equal((await sql`SELECT user_id FROM fam_legacy_migration_profiles WHERE user_id = ${c.id};`)[0].length,0);
  const rollbackSql=(...args)=>sql(...args);
  rollbackSql.begin=callback=>sql.begin(tx=>callback((strings,...values)=>{
    if(strings.join(' ').includes('INSERT INTO fam_legacy_migration_profiles')&&values[0]===d.id)throw Error('synthetic batch failure');
    return tx(strings,...values);
  }));
  assert.deepEqual(await createSyntheticProfileStageRepository(rollbackSql).stageBatch([c,d]),{ok:false,code:'STAGING_UNAVAILABLE'});
  for(const id of [c.id,d.id])assert.equal((await sql`SELECT user_id FROM fam_legacy_migration_profiles WHERE user_id = ${id};`)[0].length,0);
  assert.deepEqual(await stage.stageBatch([c,d]),ok(2,0));
  const version=prepareSyntheticProfileBatch([a]).profiles[0].profile_version;
  const challenge='e'.repeat(64),subject='990000000010';
  await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id,user_id,profile_version,issuer,subject,expires_at,consumed)
    VALUES (${challenge},${a.id},${version},${issuer},${subject},Unwrap(CurrentUtcTimestamp()+Interval('PT4M')),false);`;
  // Mutate individually valid fields while leaving the approved digest and challenge unchanged.
  await sql`UPDATE fam_legacy_migration_profiles SET role = 'school_admin' WHERE user_id = ${a.id};`;
  const input={challengeId:challenge,legacyUserId:a.id,profileVersion:version,issuer,subject};
  assert.deepEqual(await repository.linkVerifiedAccount(input),{ok:false,code:'LINK_UNAVAILABLE'});
  await sql`UPDATE fam_legacy_migration_profiles SET role = 'student', class_name = '8А' WHERE user_id = ${a.id};`;
  assert.deepEqual(await repository.linkVerifiedAccount(input),{ok:false,code:'LINK_UNAVAILABLE'});
  await sql`UPDATE fam_legacy_migration_profiles SET class_name = '7А', avatar_url = CAST(NULL AS Utf8?) WHERE user_id = ${a.id};`;
  assert.deepEqual(await repository.linkVerifiedAccount(input),{ok:false,code:'LINK_UNAVAILABLE'});
  assert.equal((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id = ${a.id};`)[0].length,0);
  assert.equal((await sql`SELECT user_id FROM fam_legacy_migration_links WHERE user_id = ${a.id};`)[0].length,0);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id = ${challenge};`)[0][0].consumed,false);
  assert.equal((await sql`SELECT ready FROM fam_legacy_migration_profiles WHERE user_id = ${a.id};`)[0][0].ready,true);
  await sql`UPDATE fam_legacy_migration_profiles SET avatar_url = '' WHERE user_id = ${a.id};`;
  assert.deepEqual(await repository.linkVerifiedAccount(input),success);
  console.log('YDB_SYNTHETIC_PROFILE_DIGEST_GUARD_PASS: valid role/class/null-empty changes blocked, challenge unconsumed, exact retry succeeds');
  assert.deepEqual(await stage.stageBatch([a]),ok(0,1));
  const final=await sql`SELECT ready FROM fam_legacy_migration_profiles WHERE user_id = ${a.id};`;
  assert.equal(final[0][0].ready,false,'reimport must never reactivate a consumed staged profile');
  assert.equal((await createDatabaseActorResolver(sql)({issuer,subject})).id,a.id);
  console.log('YDB_SYNTHETIC_PROFILE_STAGE_PASS: retry, immutable roles, inactive state, batch rollback and linked profile replay');
  // The actual linking primitive must accept normal legacy UUIDs as well as
  // synthetic fixture IDs; the school catalog is explicit and the row remains
  // staged until both independently verified proofs are supplied.
  const legacyId='12345678-1234-4234-8234-123456789abc',legacySubject='990000000100',legacyChallenge='f'.repeat(64);
  const legacyStage=createLegacyProfileStageRepository(sql,{schoolIds:['reviewed-school-id']});
  const legacySourceProfile={id:legacyId,school_id:'reviewed-school-id',role:'student',first_name:'Synthetic',last_name:'Legacy',
    class_name:'8А',city:null,avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required'};
  const authStatus=(checkedAt,{bannedUntil=null,deletedAt=null,isAnonymous=false}={})=>({deletedAt,bannedUntil,isAnonymous,checkedAt});
  const checkedAt=Math.floor(Date.now()/1000);
  const sourceRows=Array.from({length:26},(_,index)=>{
    const id=index===0?legacyId:`9${String(1000000+index).padStart(7,'0')}-1234-4234-8234-123456789abc`;
    return {id,school_id:'reviewed-school-id',role:'student',first_name:'Synthetic',last_name:'Legacy',class_name:'8А',city:null,
      avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:id,
      deleted_at:null,banned_until:null,is_anonymous:false};
  });
  const sourceDigest=createHash('sha256').update(JSON.stringify(['fam-ru-legacy-profile-source-v1',sourceRows])).digest('hex');
  const exportedProfiles=await exportLegacyProfiles({snapshotReader:{async readSnapshot(){
    return {ok:true,rows:sourceRows,snapshotDigest:sourceDigest};
  }},schoolIds:['reviewed-school-id'],nowSeconds:()=>checkedAt});
  assert.equal(exportedProfiles.ok,true,JSON.stringify(exportedProfiles));
  const manifest=exportedProfiles.stage_manifest_sha256;
  let batchCalls=0,interruptOnce=true;
  const interruptibleStage={async stageBatch(batch){
    batchCalls++;
    if(batchCalls===2&&interruptOnce){interruptOnce=false;return {ok:false,code:'SYNTHETIC_INTERRUPTION'};}
    return legacyStage.stageBatch(batch);
  }};
  const interrupted=await stageLegacyProfileExport({exported:exportedProfiles,repository:interruptibleStage,
    schoolIds:['reviewed-school-id']});
  assert.equal(interrupted.ok,false);assert.equal(interrupted.code,'SYNTHETIC_INTERRUPTION');
  assert.equal(interrupted.completed_chunks,1);assert.equal(interrupted.inserted,25);assert.equal(interrupted.resume_supported,true);
  const staged=await stageLegacyProfileExport({exported:exportedProfiles,repository:interruptibleStage,
    schoolIds:['reviewed-school-id']});
  assert.deepEqual(staged,{ok:true,code:'LEGACY_PROFILE_STAGE_DONE',inserted:1,unchanged:25,completed_chunks:2,
    stage_manifest_sha256:manifest,live_import_authorized:false});
  const legacyProfile=(await sql`SELECT profile_version,ready FROM fam_legacy_migration_profiles WHERE user_id=${legacyId};`)[0]?.[0];
  assert.equal(legacyProfile.ready,true);
  await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id,user_id,profile_version,issuer,subject,expires_at,consumed)
    VALUES (${legacyChallenge},${legacyId},${legacyProfile.profile_version},${issuer},${legacySubject},
      Unwrap(CurrentUtcTimestamp()+Interval('PT4M')),false);`;
  const legacyInput={challengeId:legacyChallenge,legacyUserId:legacyId,
    profileVersion:legacyProfile.profile_version,issuer,subject:legacySubject};
  assert.deepEqual(await repository.linkVerifiedAccount(legacyInput),{ok:false,code:'LINK_UNAVAILABLE'});
  await sql`INSERT INTO fam_school_bootstrap_seals (school_id, sealed_at)
    VALUES ('reviewed-school-id', CurrentUtcTimestamp());`;
  assert.deepEqual(await repository.linkVerifiedAccount(legacyInput),fail,'seal without catalogue entry must not grant an account');
  await sql`INSERT INTO fam_schools (id,name,city) VALUES ('reviewed-school-id','Synthetic reviewed school',NULL);`;
  const legacyResult=await repository.linkVerifiedAccount({challengeId:legacyChallenge,legacyUserId:legacyId,
    profileVersion:legacyProfile.profile_version,issuer,subject:legacySubject});
  assert.deepEqual(legacyResult,success);
  assert.equal((await createDatabaseActorResolver(sql)({issuer,subject:legacySubject})).id,legacyId);
  console.log('YDB_REVIEWED_PROFILE_STAGE_PASS: read-only export, bounded 26-row staging, interrupted chunk recovery, ordinary UUID and digest-bound atomic link');

  // A fresh pair of proofs cannot turn a source role into target authority.
  const adminId='12345678-1234-4234-8234-123456789abf',adminSubject='990000000102',adminChallenge='8'.repeat(64);
  const adminProfile={...legacySourceProfile,id:adminId,role:'school_admin'};
  assert.deepEqual(await legacyStage.stageBatch([{profile:adminProfile,authStatus:authStatus(Math.floor(Date.now()/1000))}]),
    {ok:true,code:'LEGACY_PROFILE_BATCH_STAGED',inserted:1,unchanged:0});
  const adminStage=(await sql`SELECT profile_version,ready,link_eligible FROM fam_legacy_migration_profiles WHERE user_id=${adminId};`)[0]?.[0];
  assert.equal(adminStage.ready,false);assert.equal(adminStage.link_eligible,true);
  await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id,user_id,profile_version,issuer,subject,expires_at,consumed)
    VALUES (${adminChallenge},${adminId},${adminStage.profile_version},${issuer},${adminSubject},
      Unwrap(CurrentUtcTimestamp()+Interval('PT4M')),false);`;
  assert.deepEqual(await repository.linkVerifiedAccount({challengeId:adminChallenge,legacyUserId:adminId,
    profileVersion:adminStage.profile_version,issuer,subject:adminSubject}),fail);
  assert.equal((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id=${adminId};`)[0].length,0);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id=${adminChallenge};`)[0][0].consumed,false);
  const adminAfterLink=(await sql`SELECT ready,link_eligible FROM fam_legacy_migration_profiles WHERE user_id=${adminId};`)[0]?.[0];
  assert.equal(adminAfterLink.ready,false);assert.equal(adminAfterLink.link_eligible,true);
  console.log('YDB_PROFILE_ROLE_AUTHORITY_GUARD_PASS: privileged role stays non-linkable pending separate review');
  // The target-bound, independently signed approval is mandatory at both
  // challenge issuance and linking. It is consumed in the link transaction.
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const verifyAuthorityReceipt=createLegacyAuthorityReceiptVerifier({reviewers:[{
    id:'synthetic-reviewer',publicKey:publicKey.export({type:'spki',format:'pem'}),
    schools:['reviewed-school-id'],roles:['school_admin'],
  }]});
  const reviewedRepository=createYdbLegacyAccountLinkRepository(sql,{verifyAuthorityReceipt});
  const receiptTime=Math.floor(Date.now()/1000);
  const payload=JSON.stringify(['v1','synthetic-reviewer',adminId,adminStage.profile_version,
    'reviewed-school-id','school_admin','student',issuer,adminSubject,receiptTime-1,receiptTime+600,'a'.repeat(64)]);
  const signature=sign(null,Buffer.from(payload),privateKey).toString('base64url');
  await sql`INSERT INTO fam_legacy_migration_authority_receipts
    (user_id,profile_version,issuer,subject,payload,signature,consumed)
    VALUES (${adminId},${adminStage.profile_version},${issuer},${adminSubject},${payload},${signature},false);`;
  const adminInput={challengeId:'7'.repeat(64),legacyUserId:adminId,profileVersion:adminStage.profile_version,
    issuer,subject:adminSubject};
  assert.deepEqual(await repository.issueProofChallenge({challengeId:adminInput.challengeId,legacyUserId:adminId,
    issuer,subject:adminSubject}),fail,'no reviewer configuration means no privileged challenge');
  assert.deepEqual(await reviewedRepository.issueProofChallenge({challengeId:adminInput.challengeId,
    legacyUserId:adminId,issuer,subject:adminSubject}),{ok:true,code:'CHALLENGE_ISSUED'});
  assert.deepEqual(await repository.linkVerifiedAccount(adminInput),fail,'approval must be verified again');
  const aborting=(...args)=>sql(...args);
  aborting.begin=callback=>sql.begin(tx=>callback((strings,...values)=>{
    if(strings.join(' ').includes('UPDATE fam_legacy_migration_authority_receipts'))throw Error('synthetic interruption');
    return tx(strings,...values);
  }));
  assert.deepEqual(await createYdbLegacyAccountLinkRepository(aborting,{verifyAuthorityReceipt}).linkVerifiedAccount(adminInput),fail);
  assert.equal((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id=${adminId};`)[0].length,0);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_authority_receipts WHERE user_id=${adminId};`)[0][0].consumed,false);
  assert.deepEqual(await reviewedRepository.linkVerifiedAccount(adminInput),success);
  assert.equal((await createDatabaseActorResolver(sql)({issuer,subject:adminSubject})).role,'school_admin');
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_authority_receipts WHERE user_id=${adminId};`)[0][0].consumed,true);
  assert.deepEqual(await reviewedRepository.linkVerifiedAccount(adminInput),fail);
  console.log('YDB_REVIEWED_AUTHORITY_PASS: scoped signed approval, atomic consumption, rollback and replay protection');


  // A temporary source-auth ban retains the profile snapshot but blocks linking.
  // When the ban clears, restaging changes the digest and invalidates the old proof.
  const bannedId='12345678-1234-4234-8234-123456789abd',bannedSubject='990000000101';
  const bannedChallenge='0'.repeat(64),freshChallenge='9'.repeat(64);
  const now=Math.floor(Date.now()/1000);
  const bannedAuth=authStatus(now,{bannedUntil:new Date((now+3600)*1000).toISOString()});
  assert.deepEqual(await legacyStage.stageBatch([{profile:{...legacySourceProfile,id:bannedId},authStatus:bannedAuth}]),
    {ok:true,code:'LEGACY_PROFILE_BATCH_STAGED',inserted:1,unchanged:0});
  const conflictId='12345678-1234-4234-8234-123456789abe';
  assert.equal((await legacyStage.stageBatch([{profile:{...legacySourceProfile,id:conflictId,first_name:'Conflict'},
    authStatus:authStatus(now)}])).ok,true);
  let bannedRow=(await sql`SELECT profile_version, ready, active, link_eligible FROM fam_legacy_migration_profiles WHERE user_id=${bannedId};`)[0][0];
  assert.equal(bannedRow.active,true);assert.equal(bannedRow.ready,false);assert.equal(bannedRow.link_eligible,false);
  await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id,user_id,profile_version,issuer,subject,expires_at,consumed)
    VALUES (${bannedChallenge},${bannedId},${bannedRow.profile_version},${issuer},${bannedSubject},
      Unwrap(CurrentUtcTimestamp()+Interval('PT4M')),false);`;
  const bannedLink={challengeId:bannedChallenge,legacyUserId:bannedId,profileVersion:bannedRow.profile_version,issuer,subject:bannedSubject};
  assert.deepEqual(await repository.linkVerifiedAccount(bannedLink),fail);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id=${bannedChallenge};`)[0][0].consumed,false);
  await sql`UPDATE fam_legacy_migration_profiles SET link_eligible=true, ready=true WHERE user_id=${bannedId};`;
  assert.deepEqual(await repository.linkVerifiedAccount(bannedLink),fail,'eligibility cannot be changed without changing the challenged digest');
  await sql`UPDATE fam_legacy_migration_profiles SET link_eligible=false, ready=false WHERE user_id=${bannedId};`;

  const refreshedAt=Math.floor(Date.now()/1000);
  assert.deepEqual(await legacyStage.stageBatch([
    {profile:{...legacySourceProfile,id:bannedId},authStatus:authStatus(refreshedAt)},
    {profile:{...legacySourceProfile,id:conflictId,first_name:'Changed'},authStatus:authStatus(refreshedAt)},
  ]),{ok:false,code:'STAGING_CONFLICT'});
  bannedRow=(await sql`SELECT profile_version, ready, link_eligible FROM fam_legacy_migration_profiles WHERE user_id=${bannedId};`)[0][0];
  assert.equal(bannedRow.ready,false);assert.equal(bannedRow.link_eligible,false);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id=${bannedChallenge};`)[0][0].consumed,false);
  assert.deepEqual(await legacyStage.stageBatch([{profile:{...legacySourceProfile,id:bannedId},authStatus:authStatus(refreshedAt)}]),
    {ok:true,code:'LEGACY_PROFILE_BATCH_STAGED',inserted:0,unchanged:1});
  bannedRow=(await sql`SELECT profile_version, ready, active, link_eligible FROM fam_legacy_migration_profiles WHERE user_id=${bannedId};`)[0][0];
  assert.equal(bannedRow.ready,true);assert.equal(bannedRow.link_eligible,true);
  assert.equal((await sql`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id=${bannedChallenge};`)[0][0].consumed,true);
  assert.deepEqual(await repository.linkVerifiedAccount(bannedLink),fail,'old profile-version proof cannot survive refreshed auth status');
  await sql`INSERT INTO fam_legacy_migration_challenges (challenge_id,user_id,profile_version,issuer,subject,expires_at,consumed)
    VALUES (${freshChallenge},${bannedId},${bannedRow.profile_version},${issuer},${bannedSubject},
      Unwrap(CurrentUtcTimestamp()+Interval('PT4M')),false);`;
  assert.deepEqual(await repository.linkVerifiedAccount({...bannedLink,challengeId:freshChallenge,profileVersion:bannedRow.profile_version}),success);
  console.log('YDB_AUTH_STATUS_LINK_GATE_PASS: temporary ban blocks link; refreshed status invalidates stale proof and requires a fresh challenge');
}
await main();
