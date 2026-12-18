import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {mapLegacyProfileSnapshot,legacyProfileStageDigest} from '../app/backend/services/legacy-profile-migration.mjs';
import {createProfileAvatarYdbImporter,prepareProfileAvatarYdbImportPlan} from './profile-avatar-ydb-import.mjs';

const owner='12345678-1234-4234-8234-123456789abc',school='reviewed-school';
const review='42345678-1234-4234-8234-123456789abc',image='52345678-1234-4234-8234-123456789abc';
const imageKey=`pending/${owner}/${image}.webp`,createdAt='2026-12-04T10:00:00.000Z';
const hash=value=>createHash('sha256').update(value).digest('hex');
const targetBytes=Buffer.from('synthetic private webp bytes');
const receipts=[{review_id:review,user_id:owner,school_id:school,image_key:imageKey,
  source_key_sha256:hash('owner/avatar.jpg'),source_sha256:hash('synthetic source'),target_sha256:hash(targetBytes),
  byte_length:18,target_byte_length:targetBytes.length,created:true,created_at:createdAt}];
function exported(overrides={}){
  const value={ok:true,code:'LEGACY_PROFILES_EXPORTED',row_count:1,avatar_count:1,source_avatar_count:1,
    avatar_deferred_count:0,live_import_authorized:false,
    source_digest:hash('synthetic source snapshot'),stage_snapshots:[{profile:{id:owner,school_id:school,role:'student',
      first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,avatar_url:'',person_type:'student',
      staff_position:null,staff_verification_status:'not_required'},
      authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:1800000000},authorityReviewRequired:false}],
    pending_avatar_media:receipts,avatar_media_manifest_sha256:hash(JSON.stringify(receipts)),...overrides};
  if(!Object.hasOwn(overrides,'stage_manifest_sha256'))value.stage_manifest_sha256=hash(JSON.stringify(value.stage_snapshots));
  return value;
}

function syntheticYdb({role='student',active=true,schoolId=school,owners=null,stages=exported().stage_snapshots,failTransactionOnce=0}={}){
  let state={reviews:[],media:[]};let transactions=0,failAt=failTransactionOnce;
  const versions=new Map(stages.map(entry=>{
    const mapped=mapLegacyProfileSnapshot(entry.profile,entry.authStatus,{schoolIds:[entry.profile.school_id],nowSeconds:entry.authStatus.checkedAt});
    return [entry.profile.id,legacyProfileStageDigest(mapped.profile,{linkEligible:true})];
  }));
  const query=(snapshot,strings,...values)=>{
    const statement=strings.join('?');
    if(statement.includes('FROM fam_user_profiles') && statement.includes('staff_verification_status')){
      const current=owners?.get(values[0])??{user_id:owner,school_id:schoolId,role,active};
      return [current?[{person_type:'student',staff_verification_status:'not_required',...current}]:[]];
    }
    if(statement.includes('FROM fam_legacy_migration_links')){
      const version=versions.get(values[0]);
      return [version?[{profile_version:version,issuer:'https://login.yandex.ru',subject:'123'}]:[]];
    }
    if(statement.includes('SELECT id FROM fam_avatar_reviews WHERE user_id'))
      return [snapshot.reviews.filter(row=>row.user_id===values[0]&&row.status==='pending').map(row=>({id:row.id}))];
    if(statement.includes('FROM fam_avatar_reviews WHERE id'))return [snapshot.reviews.filter(row=>row.id===values[0])];
    if(statement.includes('FROM fam_pending_media')&&statement.includes('WHERE object_key'))
      return [snapshot.media.filter(row=>row.object_key===values[0])];
    if(statement.includes('SELECT object_key FROM fam_pending_media'))return [snapshot.media.filter(row=>row.object_key===values[0]).map(row=>({object_key:row.object_key}))];
    if(statement.includes('SELECT id FROM fam_listings')||statement.includes('SELECT idea_id FROM fam_idea_images')
        ||statement.includes('SELECT id FROM fam_avatar_reviews WHERE image_key'))return [[]];
    if(statement.includes('INSERT INTO fam_pending_media')){
      snapshot.media.push({object_key:values[0],user_id:values[1],created_at:values[2],status:'linked',claim_token:'',claim_until:values[3]});return [[]];
    }
    if(statement.includes('UPDATE fam_pending_media')){
      const row=snapshot.media.find(item=>item.object_key===values[0]);
      if(row){row.status='linked';row.claim_token='';row.claim_until=values[1];}return [[]];
    }
    if(statement.includes('INSERT INTO fam_avatar_reviews')){
      snapshot.reviews.push({id:values[0],user_id:values[1],school_id:values[2],image_key:values[3],status:'pending',
        created_at:values[4],reviewed_by:'',reviewed_at:null});return [[]];
    }
    throw new Error(`unexpected synthetic query: ${statement}`);
  };
  const sql=(strings,...values)=>query(state,strings,...values);
  sql.begin=async callback=>{transactions++;const working=structuredClone(state);const tx=(strings,...values)=>query(working,strings,...values);
    try{const result=await callback(tx);if(transactions===failAt){failAt=0;throw Error('synthetic interrupted transaction');}
      state=working;return result;}catch(error){throw new Error('transaction rollback',{cause:error});}};
  return {sql,get state(){return structuredClone(state);},get transactions(){return transactions;}};
}

test('profile avatar importer creates linked private media and only a fresh pending review; exact retry is idempotent',async()=>{
  const database=syntheticYdb(),calls={gets:[],deletes:[]};
  const importer=createProfileAvatarYdbImporter(database.sql,{mediaStore:{async get(key){calls.gets.push(key);return Buffer.from(targetBytes);},
    async delete(key){calls.deletes.push(key);}}});
  const first=await importer.importBatch(exported());
  assert.equal(first.code,'PROFILE_AVATAR_IMPORT_DONE');assert.equal(first.inserted,1);assert.equal(first.unchanged,0);
  assert.deepEqual(database.state.reviews.map(row=>({user_id:row.user_id,status:row.status,reviewed_by:row.reviewed_by})),
    [{user_id:owner,status:'pending',reviewed_by:''}]);
  assert.deepEqual(database.state.media.map(row=>({user_id:row.user_id,status:row.status,claim_token:row.claim_token})),
    [{user_id:owner,status:'linked',claim_token:''}]);
  const retry=await importer.importBatch(exported());
  assert.equal(retry.code,'PROFILE_AVATAR_IMPORT_DONE');assert.equal(retry.inserted,0);assert.equal(retry.unchanged,1);
  assert.equal(calls.gets.length,2);assert.deepEqual(calls.deletes,[]);
});

test('reviewed administrator avatar remains private and requires the matching linked profile',async()=>{
  const base=exported().stage_snapshots[0];
  const stages=[{...base,profile:{...base.profile,role:'school_admin'},authorityReviewRequired:true}];
  const input=exported({stage_snapshots:stages});
  const db=syntheticYdb({role:'school_admin',stages});
  const importer=createProfileAvatarYdbImporter(db.sql,{mediaStore:{get:async()=>Buffer.from(targetBytes),delete:async()=>{}}});
  assert.equal((await importer.importBatch(input)).inserted,1);
  assert.equal(db.state.reviews[0].status,'pending');
  assert.equal(db.state.reviews[0].reviewed_by,'');
  const mismatched=syntheticYdb({role:'student',stages});
  const refused=createProfileAvatarYdbImporter(mismatched.sql,{mediaStore:{get:async()=>Buffer.from(targetBytes),delete:async()=>{}}});
  assert.equal((await refused.importBatch(input)).code,'PROFILE_AVATAR_OWNER_NOT_VERIFIED');
  assert.equal(mismatched.state.reviews.length,0);
});

test('profile avatar importer refuses mismatched, inactive, or cross-school owners',async()=>{
  for(const options of [{active:false},{role:'school_admin'},{schoolId:'another-school'}]){
    const database=syntheticYdb(options),removed=[];
    const importer=createProfileAvatarYdbImporter(database.sql,{mediaStore:{get:async()=>Buffer.from(targetBytes),delete:async key=>removed.push(key)}});
    assert.equal((await importer.importBatch(exported())).code,'PROFILE_AVATAR_OWNER_NOT_VERIFIED');
    assert.deepEqual(database.state,{reviews:[],media:[]});assert.deepEqual(removed,[imageKey]);
  }
});

test('profile avatar importer checks private bytes and refuses unresolved authority before YDB access',async()=>{
  const database=syntheticYdb();let begins=0;
  const sql=database.sql;sql.begin=async()=>{begins++;throw Error('must not begin');};
  const removed=[];const importer=createProfileAvatarYdbImporter(sql,{mediaStore:{get:async()=>Buffer.from('wrong'),delete:async key=>removed.push(key)}});
  assert.equal((await importer.importBatch(exported())).code,'PROFILE_AVATAR_PRIVATE_OBJECT_MISMATCH');
  const privileged=exported({stage_snapshots:[{profile:{id:owner,school_id:school,role:'school_admin',first_name:'Synthetic',
    last_name:'Migration',class_name:'7А',city:null,person_type:'student',staff_position:null,
    staff_verification_status:'not_required',avatar_url:''},
    authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:1800000000},authorityReviewRequired:true}]});
  assert.equal(prepareProfileAvatarYdbImportPlan(privileged).ok,true);
  const unsupported=exported({stage_snapshots:[{...privileged.stage_snapshots[0],profile:{...privileged.stage_snapshots[0].profile,person_type:'parent'}}]});
  assert.equal((await importer.importBatch(unsupported)).code,'PROFILE_AVATAR_LINK_OR_AUTHORITY_REQUIRED');
  assert.equal(begins,0);assert.deepEqual(removed,[imageKey]);
});

test('profile avatar plan rejects changed receipts, non-empty source URLs, and live import authority',()=>{
  assert.equal(prepareProfileAvatarYdbImportPlan(exported()).ok,true);
  for(const invalid of [
    exported({live_import_authorized:true}),
    exported({stage_manifest_sha256:hash('wrong stage manifest')}),
    exported({pending_avatar_media:[{...receipts[0],source_sha256:hash('tampered source')}]}),
    exported({pending_avatar_media:[{...exported().pending_avatar_media[0],image_key:`pending/${owner}/../../x.webp`}]}),
    exported({stage_snapshots:[{...exported().stage_snapshots[0],profile:{...exported().stage_snapshots[0].profile,avatar_url:'https://legacy.invalid/avatar.jpg'}}]}),
    exported({avatar_count:0}),
  ])assert.equal(prepareProfileAvatarYdbImportPlan(invalid).ok,false);
});

test('profile avatar importer persists bounded chunks and resumes as an exact retry',async()=>{
  const stages=[],media=[];const owners=new Map();
  for(let index=0;index<501;index++){
    const suffix=String(index+1).padStart(12,'0');
    const userId=`90000000-0000-4000-8000-${suffix}`;
    const reviewId=`a0000000-0000-4000-8000-${suffix}`;
    const imageId=`b0000000-0000-4000-8000-${suffix}`;
    const key=`pending/${userId}/${imageId}.webp`;
    owners.set(userId,{user_id:userId,school_id:school,role:'student',active:true});
    stages.push({profile:{id:userId,school_id:school,role:'student',first_name:'Synthetic',last_name:'Batch',class_name:'7А',
      city:null,avatar_url:'',person_type:'student',staff_position:null,staff_verification_status:'not_required'},
      authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:1800000000},authorityReviewRequired:false});
    media.push({review_id:reviewId,user_id:userId,school_id:school,image_key:key,source_key_sha256:hash(`key-${index}`),
      source_sha256:hash(`source-${index}`),target_sha256:hash(targetBytes),byte_length:18,target_byte_length:targetBytes.length,
      created:true,created_at:createdAt});
  }
  const input={ok:true,code:'LEGACY_PROFILES_EXPORTED',row_count:stages.length,avatar_count:media.length,
    source_avatar_count:media.length,avatar_deferred_count:0,live_import_authorized:false,source_digest:hash('many profiles'),
    stage_snapshots:stages,stage_manifest_sha256:hash(JSON.stringify(stages)),pending_avatar_media:media,
    avatar_media_manifest_sha256:hash(JSON.stringify(media))};
  const db=syntheticYdb({owners,stages,failTransactionOnce:2});
  const importer=createProfileAvatarYdbImporter(db.sql,{mediaStore:{async get(){return Buffer.from(targetBytes);},async delete(){}}});
  const interrupted=await importer.importBatch(input);
  assert.equal(interrupted.ok,false);assert.equal(interrupted.committed_chunks,1);assert.equal(interrupted.resume_supported,true);
  assert.equal(db.transactions,2);assert.equal(db.state.reviews.length,500);assert.equal(db.state.media.length,500);
  const retry=await importer.importBatch(input);
  assert.equal(retry.code,'PROFILE_AVATAR_IMPORT_DONE');assert.equal(retry.inserted,1);assert.equal(retry.unchanged,500);
  assert.equal(retry.completed_chunks,2);assert.equal(db.transactions,4);assert.equal(db.state.reviews.length,501);
  const exactRetry=await importer.importBatch(input);
  assert.equal(exactRetry.inserted,0);assert.equal(exactRetry.unchanged,501);assert.equal(db.transactions,6);
});
