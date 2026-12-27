import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresLegacyProfileSnapshotReader, exportLegacyProfiles } from './legacy-profile-source-export.mjs';
import { prepareLegacyProfileStageBatch } from './synthetic-profile-stage-ydb.mjs';
import { createHash,randomBytes } from 'node:crypto';
import { createSyntheticRestrictedArchive } from './synthetic-restricted-archive.mjs';

const id='12345678-1234-4234-8234-123456789abc',school='source-school-1',checkedAt=1800000000;
const row=(overrides={})=>({id,school_id:school,role:'student',first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,
  avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:id,deleted_at:null,
  banned_until:null,is_anonymous:false,...overrides});

function makeSource(rows,{mutateOnSecond=false,fail=false,authOrphan=false,authOrphanRows=[]}={}){
  let tx=0,snapshot;const calls=[];
  const pool={calls,async connect(){return{async query(sql,params=[]){
    calls.push({sql,params});
    if(sql.startsWith('BEGIN TRANSACTION')){tx++;snapshot=structuredClone(rows);if(mutateOnSecond&&tx===2)snapshot[0].role='school_admin';return{rows:[]};}
    if(sql==='SET LOCAL row_security = off')return{rows:[]};
    if(sql==='COMMIT'||sql==='ROLLBACK'){snapshot=undefined;return{rows:[]};}
    assert.ok(snapshot,'all profile/auth fields use one repeatable-read transaction');
    if(fail)throw Error('synthetic source failure');
    if(sql.startsWith('SELECT EXISTS'))return{rows:[{has_orphans:authOrphan||authOrphanRows.length>0}]};
    if(sql.startsWith('SELECT u.id::text'))return{rows:structuredClone(authOrphanRows)};
    const [after,limit]=params;
    return{rows:snapshot.filter(value=>after===null||value.id>after).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
  },release(){calls.push({sql:'RELEASE'});}};}};
  pool.reader=createPostgresLegacyProfileSnapshotReader(pool);return pool;
}

test('reads minimum profile and auth status fields in bounded read-only snapshots',async()=>{
  const source=makeSource([row()]);
  const snapshot=await source.reader.readSnapshot({pageSize:1,maxRows:10});
  assert.equal(snapshot.ok,true,JSON.stringify(snapshot));assert.equal(snapshot.rows.length,1);
  assert.equal(source.calls[0].sql,'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(source.calls[1].sql,'SET LOCAL row_security = off');
  const query=source.calls.find(call=>call.sql.startsWith('SELECT p.id'))?.sql;
  assert.ok(query);assert.match(query,/LEFT JOIN auth\.users/);assert.doesNotMatch(query,/email|encrypted_password|token|identity_data|raw_app_meta_data|raw_user_meta_data/i);
  assert.equal(source.calls.at(-2).sql,'COMMIT');assert.equal(source.calls.at(-1).sql,'RELEASE');
});

test('exports UUID-preserving profiles without identity claims or live import authority',async()=>{
  const result=await exportLegacyProfiles({snapshotReader:makeSource([row()]).reader,schoolIds:[school],nowSeconds:()=>checkedAt});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.row_count,1);
  assert.equal(result.stage_manifest_sha256.length,64);
  const staged=prepareLegacyProfileStageBatch(result.stage_snapshots,{schoolIds:[school],nowSeconds:checkedAt});
  assert.equal(staged.ok,true,JSON.stringify(staged));assert.equal(staged.profiles[0].user_id,id);assert.equal(staged.profiles[0].active,true);
  assert.equal(Object.hasOwn(result.stage_snapshots[0].profile,'email'),false);
  assert.equal(Object.hasOwn(result.stage_snapshots[0].profile,'issuer'),false);assert.equal(Object.hasOwn(result.stage_snapshots[0].profile,'subject'),false);
  assert.equal(result.live_import_authorized,false);
});

test('keeps role-bearing profiles in the restricted stage for independent review',async()=>{
  const admin=row({role:'school_admin'});
  const staff=row({id:'22345678-1234-4234-8234-123456789abc',auth_id:'22345678-1234-4234-8234-123456789abc',person_type:'school_staff',class_name:null,
    staff_position:'Director',staff_verification_status:'approved'});
  const student=row({id:'32345678-1234-4234-8234-123456789abc',auth_id:'32345678-1234-4234-8234-123456789abc'});
  const result=await exportLegacyProfiles({snapshotReader:makeSource([admin,staff,student]).reader,
    schoolIds:[school],nowSeconds:()=>checkedAt});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.row_count,3);assert.equal(result.authority_review_required_count,2);
  const staged=prepareLegacyProfileStageBatch(result.stage_snapshots,{schoolIds:[school],nowSeconds:checkedAt});
  assert.equal(staged.ok,true,JSON.stringify(staged));
  assert.deepEqual(staged.profiles.map(value=>[value.role,value.person_type,value.link_eligible]),[
    ['school_admin','student',true],['student','school_staff',true],['student','student',true],
  ]);
  assert.equal(staged.profiles[0].active,true);assert.equal(staged.profiles[0].profile_version.length,64);
  assert.equal(result.live_import_authorized,false);
});

test('uses auth status for inactive/blocked identities and refuses unresolved avatar or school data',async()=>{
  const deleted=await exportLegacyProfiles({snapshotReader:makeSource([row({deleted_at:'2026-09-01T00:00:00.000000Z'})]).reader,
    schoolIds:[school],nowSeconds:()=>checkedAt});
  assert.equal(deleted.ok,true);const deletedStage=prepareLegacyProfileStageBatch(deleted.stage_snapshots,{schoolIds:[school],nowSeconds:checkedAt});
  assert.equal(deletedStage.profiles[0].active,false);assert.equal(deletedStage.profiles[0].link_eligible,false);
  const banned=await exportLegacyProfiles({snapshotReader:makeSource([row({banned_until:'2027-12-01T00:00:00.000000Z'})]).reader,
    schoolIds:[school],nowSeconds:()=>checkedAt});
  assert.equal(banned.ok,true);const bannedStage=prepareLegacyProfileStageBatch(banned.stage_snapshots,{schoolIds:[school],nowSeconds:checkedAt});
  assert.equal(bannedStage.profiles[0].active,true);assert.equal(bannedStage.profiles[0].link_eligible,false);
  const avatar=await exportLegacyProfiles({snapshotReader:makeSource([row({avatar_url:'https://source.invalid/private/avatar'})]).reader,
    schoolIds:[school],nowSeconds:()=>checkedAt});
  assert.equal(avatar.code,'AVATAR_RECONCILIATION_REQUIRED');
  const wrongSchool=await exportLegacyProfiles({snapshotReader:makeSource([row()]).reader,schoolIds:['another-school'],nowSeconds:()=>checkedAt});
  assert.equal(wrongSchool.code,'INVALID_PROFILE_AUTHORITY');
});

test('rejects source drift, orphaned auth identities and source read failures',async()=>{
  assert.equal((await exportLegacyProfiles({snapshotReader:makeSource([row()],{mutateOnSecond:true}).reader,
    schoolIds:[school],nowSeconds:()=>checkedAt})).code,'PROFILE_SOURCE_CHANGED_DURING_EXPORT');
  const orphan=makeSource([row({auth_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'})]);
  assert.equal((await orphan.reader.readSnapshot()).code,'PROFILE_AUTH_USER_MISSING');
  const missingProfile=makeSource([row()],{authOrphan:true});
  assert.equal((await missingProfile.reader.readSnapshot()).code,'PROFILE_AUTH_WITHOUT_PROFILE');
  assert.equal(missingProfile.calls.at(-2).sql,'ROLLBACK');
  assert.match(missingProfile.calls[2].sql,/NOT EXISTS.*public\.profiles/s);
  const broken=makeSource([row()],{fail:true});
  assert.equal((await broken.reader.readSnapshot()).code,'PROFILE_SOURCE_READ_FAILED');
  assert.equal(broken.calls.at(-2).sql,'ROLLBACK');assert.equal(broken.calls.at(-1).sql,'RELEASE');
});

test('requires a verified encrypted archive for every auth identity without a profile',async()=>{
  const sourceId='42345678-1234-4234-8234-123456789abc',reviewer='52345678-1234-4234-8234-123456789abc';
  const payload=Buffer.from(JSON.stringify([sourceId,null,null,false]));
  const sha=createHash('sha256').update(payload).digest('hex');
  const store=new Map();
  const archive=createSyntheticRestrictedArchive({environment:'synthetic',key:randomBytes(32),
    authorizeReview:async x=>x.sourceTable==='auth.users'&&x.reviewedBy===reviewer,
    store:{async putIfAbsent(key,bytes){if(!store.has(key))store.set(key,bytes);},async get(key){return store.get(key);}}});
  const sealed=await archive.archive({sourceTable:'auth.users',sourceId,sourceSha256:sha,reviewedBy:reviewer,payload});
  assert.equal(sealed.ok,true);
  const decision={source_id:sourceId,source_sha256:sha,reviewed_by:reviewer,archive_receipt:sealed.receipt};
  const source=makeSource([row()],{authOrphanRows:[{source_id:sourceId,source_sha256:sha}]});
  const verifyArchiveReceipt=async d=>{
    const restored=await archive.restore({sourceTable:d.source_table,sourceId:d.source_id,
      sourceSha256:d.source_sha256,reviewedBy:d.reviewed_by,receipt:d.archive_receipt});
    return restored.ok&&createHash('sha256').update(restored.bytes).digest('hex')===d.source_sha256;
  };
  const run=review=>exportLegacyProfiles({snapshotReader:source.reader,schoolIds:[school],
    nowSeconds:()=>checkedAt,orphanAccountReview:review});
  assert.equal((await run()).code,'PROFILE_AUTH_WITHOUT_PROFILE');
  assert.equal((await run({decisions:[decision],verifyArchiveReceipt:async()=>false})).code,'PROFILE_AUTH_ARCHIVE_PROOF_REQUIRED');
  assert.equal((await run({decisions:[{...decision,source_sha256:'a'.repeat(64)}],verifyArchiveReceipt})).code,'PROFILE_AUTH_REVIEW_REQUIRED');
  const exported=await run({decisions:[decision],verifyArchiveReceipt});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.deepEqual(exported.auth_orphan_archive_receipts,[decision]);
  assert.equal(exported.auth_orphan_archive_manifest_sha256.length,64);
  assert.equal(exported.stage_snapshots.length,1);
  assert.equal(exported.live_import_authorized,false);
});
