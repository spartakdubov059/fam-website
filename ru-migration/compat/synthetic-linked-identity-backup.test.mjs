import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {sealSyntheticLinkedIdentities,openSyntheticLinkedIdentities,compareSyntheticLinkedIdentities,readSyntheticLinkedIdentities,readSyntheticCatalogIdentityEvidence,validateSyntheticLinkedIdentityEvidence,checkSyntheticCatalogAccountCoverage,checkSyntheticIdentityInventory} from './synthetic-linked-identity-backup.mjs';
import {prepareLegacyProfileStageBatch} from './synthetic-profile-stage-ydb.mjs';
import {mapLegacyProfileForMigration,legacyProfileStageDigest} from '../app/backend/services/legacy-profile-migration.mjs';
const row={user_id:'11111111-1111-4111-8111-111111111111',school_id:'synthetic-school',
 issuer:'https://login.yandex.ru',subject:'90000000000000000001',profile_version:'a'.repeat(64),role:'student',active:true};

test('full recovery rejects unexpected identities and requires both complete inventories',async()=>{
 let profiles=[],links=[];
 const sql=async strings=>[strings.join('').includes('fam_user_profiles')?profiles:links];
 assert.equal((await checkSyntheticIdentityInventory(sql,[row])).ok,true);
 assert.equal((await checkSyntheticIdentityInventory(sql,[row],{complete:true})).code,'SYNTHETIC_IDENTITY_INVENTORY_INCOMPLETE');
 profiles=[{user_id:row.user_id}];links=[{user_id:row.user_id}];
 assert.equal((await checkSyntheticIdentityInventory(sql,[row],{complete:true})).ok,true);
 links=[{user_id:'22222222-2222-4222-8222-222222222222'}];
 assert.equal((await checkSyntheticIdentityInventory(sql,[row])).code,'SYNTHETIC_IDENTITY_INVENTORY_CONFLICT');
 links=[];profiles.push({user_id:row.user_id});
 assert.equal((await checkSyntheticIdentityInventory(sql,[row])).ok,false);
});

test('complete catalog requires all eligible accounts and rejects changed or banned links',()=>{
 const snapshot={profile:{id:row.user_id,school_id:row.school_id,role:'student',first_name:null,last_name:null,
   class_name:null,city:null,avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required'},
   authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:1800000000}};
 const staged=prepareLegacyProfileStageBatch([snapshot],{schoolIds:[row.school_id],nowSeconds:1800000000});
 assert.equal(staged.ok,true);
 const linked={...row,profile_version:staged.profiles[0].profile_version};
 const plan={stage_snapshots:[snapshot]};
 assert.deepEqual(checkSyntheticCatalogAccountCoverage(plan,[]).missing_user_ids,[row.user_id]);
 assert.deepEqual(checkSyntheticCatalogAccountCoverage(plan,[linked]).missing_user_ids,[]);
 assert.equal(checkSyntheticCatalogAccountCoverage(plan,[{...linked,role:'school_admin'}]).ok,false);
 assert.equal(checkSyntheticCatalogAccountCoverage(plan,[{...linked,profile_version:'b'.repeat(64)}]).ok,false);
 const banned={...snapshot,authStatus:{...snapshot.authStatus,bannedUntil:'2028-01-01T00:00:00Z'}};
 const bannedCoverage=checkSyntheticCatalogAccountCoverage({stage_snapshots:[banned]},[]);
 assert.deepEqual(bannedCoverage.missing_user_ids,[]);
 assert.deepEqual(bannedCoverage.review_required,[{user_id:row.user_id,reason:'source_restricted'}]);
 const deleted={...snapshot,authStatus:{...snapshot.authStatus,deletedAt:'2026-01-01T00:00:00Z'}};
 assert.deepEqual(checkSyntheticCatalogAccountCoverage({stage_snapshots:[deleted]},[]).review_required,
   [{user_id:row.user_id,reason:'source_inactive'}]);
 assert.equal(checkSyntheticCatalogAccountCoverage({stage_snapshots:[banned]},[linked]).ok,false);
 assert.equal(checkSyntheticCatalogAccountCoverage({stage_snapshots:[snapshot,snapshot]},[]).ok,false);
});

test('empty identity scopes compare equal only to another empty scope',()=>{
 assert.equal(compareSyntheticLinkedIdentities([],[]).ok,true);
 assert.equal(compareSyntheticLinkedIdentities([row],[]).ok,false);
 assert.equal(compareSyntheticLinkedIdentities([],[row]).ok,false);
});

test('encrypted identity evidence preserves links and rejects tampering or wrong key',()=>{
 const key=randomBytes(32),backup=sealSyntheticLinkedIdentities([row],key);
 assert.equal(backup.ok,true);
 const opened=openSyntheticLinkedIdentities(backup.bytes,key,backup.sha256);
 assert.deepEqual(opened.identities,[row]);
 assert.equal(openSyntheticLinkedIdentities(backup.bytes,randomBytes(32),backup.sha256).ok,false);
 const damaged=Buffer.from(backup.bytes);damaged[damaged.length-1]^=1;
 assert.equal(openSyntheticLinkedIdentities(damaged,key,backup.sha256).ok,false);
 assert.equal(compareSyntheticLinkedIdentities([row],[{...row,subject:'90000000000000000002'}]).ok,false);
 assert.equal(compareSyntheticLinkedIdentities([row],[{...row,role:'school_admin'}]).ok,false);
 assert.equal(compareSyntheticLinkedIdentities([row],[{...row,active:false}]).ok,false);
 const disabled={...row,active:false};
 const disabledBackup=sealSyntheticLinkedIdentities([disabled],key);
 assert.deepEqual(openSyntheticLinkedIdentities(disabledBackup.bytes,key,disabledBackup.sha256).identities,[disabled]);
 const {active,...missingState}=row;
 assert.equal(sealSyntheticLinkedIdentities([missingState],key).ok,false);
});
test('reject duplicate, foreign and unsupported identities',()=>{
 const key=randomBytes(32);
 for(const rows of [[row,row],[{...row,issuer:'https://other.invalid'}],[{...row,subject:'123'}],[{...row,role:'admin'}]])
  assert.equal(sealSyntheticLinkedIdentities(rows,key).ok,false);
});
test('read rejects broken links and invalid scope without writing',async()=>{
 const sql=async()=>[[{...row,link_issuer:row.issuer,link_subject:'90000000000000000002',
  staged_version:row.profile_version,staged_school:row.school_id,ready:false}]];
 assert.equal((await readSyntheticLinkedIdentities(sql,[row.user_id])).code,'SYNTHETIC_IDENTITY_LINK_CONFLICT_SUBJECT');
 assert.equal((await readSyntheticLinkedIdentities(sql,[row.user_id,row.user_id])).ok,false);
});

test('council membership survives an encrypted identity backup without granting a role',()=>{
 const council={...row,role:'council_member'},key=randomBytes(32);
 const backup=sealSyntheticLinkedIdentities([council],key);
 assert.equal(backup.ok,true);
 assert.deepEqual(openSyntheticLinkedIdentities(backup.bytes,key,backup.sha256).identities,[council]);
 assert.equal(compareSyntheticLinkedIdentities([council],[row]).ok,false);
});

test('catalog identity evidence checks every staged account and refuses unproven profiles',async()=>{
 const plan={stage_snapshots:[{profile:{id:row.user_id}}]};
 const empty=async()=>[[]];
 assert.deepEqual((await readSyntheticCatalogIdentityEvidence(empty,plan)).identities,[]);
 const conflict=async strings=>[strings.join('?').includes('fam_user_profiles')?[{user_id:row.user_id}]:[]];
 assert.equal((await readSyntheticCatalogIdentityEvidence(conflict,plan)).code,'SYNTHETIC_IDENTITY_UNPROVEN');
 const profile={id:row.user_id,school_id:row.school_id,role:row.role,active:true,first_name:'Тест',
   last_name:null,class_name:null,city:null,avatar_url:'',person_type:'student',staff_position:null,
   staff_verification_status:'not_required'};
 const version=legacyProfileStageDigest(mapLegacyProfileForMigration(profile,{schoolIds:[row.school_id]}).profile,{linkEligible:true});
 const identity={...row,profile_version:version};
 const linked=async strings=>{
   const query=strings.join('?');
   if(query.includes('INNER JOIN'))return [[{...identity,...profile,link_issuer:row.issuer,link_subject:row.subject,
     staged_version:version,staged_school:row.school_id,staged_active:true,ready:false}]];
   return [[{user_id:row.user_id}]];
 };
 assert.deepEqual((await readSyntheticCatalogIdentityEvidence(linked,plan)).identities,[identity]);
 profile.first_name='Изменено';
 assert.equal((await readSyntheticCatalogIdentityEvidence(linked,plan)).code,'SYNTHETIC_IDENTITY_PROFILE_CONTENT_CONFLICT');
 profile.first_name='Тест';
 profile.avatar_url='https://external.invalid/avatar';
 assert.equal((await readSyntheticCatalogIdentityEvidence(linked,plan)).code,'SYNTHETIC_IDENTITY_PROFILE_CONTENT_CONFLICT');
 assert.equal((await readSyntheticCatalogIdentityEvidence(empty,{stage_snapshots:[...plan.stage_snapshots,...plan.stage_snapshots]})).ok,false);
 assert.equal(validateSyntheticLinkedIdentityEvidence([row,row]).ok,false);
});

test('catalog evidence uses bounded batches and rejects foreign or duplicate rows',async()=>{
 const ids=Array.from({length:451},(_,i)=>'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const plan={stage_snapshots:ids.map(id=>({profile:{id}}))};
 let calls=0;
 const empty=async()=>{calls++;return [[]];};
 assert.deepEqual((await readSyntheticCatalogIdentityEvidence(empty,plan)).identities,[]);
 assert.equal(calls,6);
 for(const rows of [[{user_id:row.user_id}],[{user_id:ids[0]},{user_id:ids[0]}]]){
   const malformed=async()=>[rows];
   assert.equal((await readSyntheticCatalogIdentityEvidence(malformed,plan)).code,'SYNTHETIC_IDENTITY_LINK_CONFLICT');
 }
});
