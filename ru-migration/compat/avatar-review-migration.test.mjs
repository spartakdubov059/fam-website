import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {legacyAvatarQueueDigest,mapLegacyAvatarQueueWithMedia} from './avatar-review-migration.mjs';
import {createAvatarReviewYdbImporter,prepareAvatarReviewImportPlan} from './avatar-review-ydb-import.mjs';

const owner='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const reviewer='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const currentId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const staleId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const school='lyceum_3';
const createdAt='2026-11-24T11:00:00.123456Z';
const queue=(id,status,created=createdAt)=>({id,user_id:owner,image_path:`${owner}/avatar_${owner}_upload-1.webp`,status,
  attempts:2,next_attempt_at:'2026-11-24T11:05:00Z',locked_until:'2026-11-24T11:06:00Z',
  last_reason_code:'provider_retry',last_reason:'synthetic only',created_at:created,updated_at:'2026-11-24T11:01:00Z'});
const digest=value=>createHash('sha256').update(value).digest('hex');
const token=id=>digest(`fam-ru-avatar-review-v1:${id}`).slice(0,32);
const imageKey=(user,id)=>{
  const value=token(id),imageId=`${value.slice(0,8)}-${value.slice(8,12)}-4${value.slice(13,16)}-8${value.slice(17,20)}-${value.slice(20,32)}`;
  return `pending/${user}/${imageId}.webp`;
};
const source=current=>[current,queue(staleId,'superseded','2026-11-24T10:00:00Z')];
const profile=(id=currentId)=>[{id:owner,school_id:school,pending_avatar_request_id:id}];
const reviews=(rows,current=currentId)=>rows.map(row=>({queue_id:row.id,source_sha256:legacyAvatarQueueDigest(row),
  decision:row.id===current?'retain':'exclude',reason_code:row.id===current?null:'stale_not_current',
  reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}));
const sourceBytes=Buffer.from('synthetic avatar source bytes');
const targetBytes=Buffer.from('synthetic private webp bytes');
function mediaStore({created=true,onDelete=()=>{}}={}){
  const files=new Map();
  return {files,async put({userId,idempotencyKey,sourceSha256}){
    const key=imageKey(userId,currentId);files.set(key,Buffer.from(targetBytes));
    return {key,contentType:'image/webp',bytes:targetBytes.length,sha256:digest(targetBytes),sourceSha256,created};
  },async get(key){return Buffer.from(files.get(key));},async delete(key){onDelete(key);files.delete(key);}};
}
async function map(queueRows=source(queue(currentId,'processing')),{store=mediaStore(),profiles=profile(),decisionRows=reviews(queueRows)}={}){
  const calls=[];
  const result=await mapLegacyAvatarQueueWithMedia(queueRows,{profiles,reviewManifest:decisionRows,
    readSourceObject:async ref=>{calls.push(ref);return {bytes:Buffer.from(sourceBytes),contentType:'image/jpeg'};},
    mediaStore:store});
  return {result,calls,store};
}

test('avatar queue import keeps only the current request private and sends it to fresh review',async()=>{
  const input=source(queue(currentId,'processing'));
  const {result,calls}=await map(input);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{bucket:'avatars-pending',key:input[0].image_path,userId:owner});
  assert.equal(result.reviews.length,1);
  assert.deepEqual(result.reviews[0],{id:currentId,user_id:owner,school_id:school,image_key:imageKey(owner,currentId),
    status:'pending',created_at:createdAt,reviewed_by:'',reviewed_at:null});
  assert.equal(result.pending_media[0].status,'linked');
  assert.equal(result.pending_media[0].claim_token,'');
  assert.equal(result.integrity[0].source_sha256,digest(sourceBytes));
  assert.equal(result.integrity[0].target_sha256,digest(targetBytes));
  assert.deepEqual(result.excluded,[{source_id:staleId,reason_code:'stale_not_current'}]);
  assert.equal(result.live_import_authorized,false);
});

test('avatar migration refuses stale, terminal, malformed-path, and unreviewed source rows',async()=>{
  const input=source(queue(currentId,'processing'));
  const staleProfile=profile(staleId);
  assert.equal((await map(input,{profiles:staleProfile}).then(x=>x.result)).code,'AVATAR_REVIEW_MANIFEST_REQUIRED');
  const altered=input.map(row=>row.id===currentId?{...row,last_reason:'changed after review'}:row);
  const alteredDecision=reviews(input);
  assert.equal((await map(altered,{decisionRows:alteredDecision})).result.code,'AVATAR_REVIEW_MANIFEST_REQUIRED');
  const badPath=input.map(row=>row.id===currentId?{...row,image_path:`${owner}/../private.webp`}:row);
  assert.equal((await map(badPath)).result.code,'INVALID_AVATAR_QUEUE_ROW');
  const terminal=input.map(row=>row.id===currentId?{...row,status:'approved'}:row);
  assert.equal((await map(terminal)).result.code,'AVATAR_REVIEW_MANIFEST_REQUIRED');
});

test('avatar transfer failure removes only bytes created during this attempt',async()=>{
  const removed=[];
  const store=mediaStore({created:true,onDelete:key=>removed.push(key)});
  store.get=async()=>Buffer.from('corrupt target bytes');
  const {result}=await map(source(queue(currentId,'queued')),{store});
  assert.equal(result.code,'AVATAR_MEDIA_TRANSFER_FAILED');
  assert.deepEqual(removed,[imageKey(owner,currentId)]);
});

function importFixture(){
  const row=queue(currentId,'queued');
  const mapped={ok:true,code:'AVATAR_REVIEW_MAPPING_READY',live_import_authorized:false,
    reviews:[{id:currentId,user_id:owner,school_id:school,image_key:imageKey(owner,currentId),status:'pending',
      created_at:createdAt,reviewed_by:'',reviewed_at:null}],
    pending_media:[{object_key:imageKey(owner,currentId),user_id:owner,created_at:createdAt,status:'linked',claim_token:'',claim_until:createdAt}],
    integrity:[{review_id:currentId,user_id:owner,image_key:imageKey(owner,currentId),source_key_sha256:digest(row.image_path),
      source_sha256:digest(sourceBytes),target_sha256:digest(targetBytes),byte_length:targetBytes.length,created:true}],
    source_receipts:[{source_id:currentId,user_id:owner,school_id:school,source_status:'queued',created_at:createdAt,
      source_sha256:legacyAvatarQueueDigest(row),current_request_match:true,decision:'retain'}],
    review_manifest:[{queue_id:currentId,source_sha256:legacyAvatarQueueDigest(row),decision:'retain',reason_code:null,
      reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}],excluded:[]};
  return mapped;
}

function syntheticYdb({suspended=false,missingOwner=false}={}){
  let state={reviews:[],media:[]};
  const sql=(strings,...values)=>query(state,strings,...values);
  function query(snapshot,strings,...values){
    const statement=strings.join('?');
    if(statement.includes('SELECT school_id,active FROM fam_user_profiles WHERE user_id')){
      if(missingOwner&&values[0]===owner)return [[]];
      return [[{school_id:school,active:true}]];
    }
    if(statement.includes('SELECT school_id,role,active FROM fam_user_profiles WHERE user_id'))return [[{school_id:school,role:'school_admin',active:true}]];
    if(statement.includes('SELECT suspension_id FROM fam_account_suspensions'))return [suspended?[{suspension_id:'suspended'}]:[]];
    if(statement.includes('SELECT id FROM fam_avatar_reviews WHERE user_id'))return [snapshot.reviews.filter(row=>row.user_id===values[0]&&row.status==='pending').map(row=>({id:row.id}))];
    if(statement.includes('FROM fam_avatar_reviews WHERE id')){
      const timestampCheck=statement.includes('exact_created');
      const id=timestampCheck?values[1]:values[0];
      return [snapshot.reviews.filter(row=>row.id===id).map(row=>timestampCheck
        ?{...row,exact_created:row.created_at===values[0]}:row)];
    }
    if(statement.includes('FROM fam_pending_media')&&statement.includes('exact_created'))
      return [snapshot.media.filter(row=>row.object_key===values[1]).map(row=>({...row,exact_created:row.created_at===values[0]}))];
    if(statement.includes('SELECT object_key FROM fam_pending_media'))return [snapshot.media.filter(row=>row.object_key===values[0]).map(row=>({object_key:row.object_key}))];
    if(statement.includes('SELECT id FROM fam_listings WHERE image_key'))return [[]];
    if(statement.includes('SELECT idea_id FROM fam_idea_images WHERE object_key'))return [[]];
    if(statement.includes('SELECT id FROM fam_avatar_reviews WHERE image_key'))return [[]];
    if(statement.includes('INSERT INTO fam_pending_media')){
      snapshot.media.push({object_key:values[0],user_id:values[1],created_at:values[2],status:'linked',claim_token:'',claim_until:values[3]});return [[]];
    }
    if(statement.includes('INSERT INTO fam_avatar_reviews')){
      snapshot.reviews.push({id:values[0],user_id:values[1],school_id:values[2],image_key:values[3],status:'pending',
        created_at:values[4],reviewed_by:'',reviewed_at:null});return [[]];
    }
    throw new Error(`unexpected synthetic query: ${statement}`);
  }
  sql.begin=async callback=>{const working=structuredClone(state);const tx=(strings,...values)=>query(working,strings,...values);
    try{const result=await callback(tx);state=working;return result;}catch(error){throw new Error('transaction rollback',{cause:error});}};
  return {sql,get state(){return structuredClone(state);}};
}

test('avatar YDB importer validates, inserts private media atomically, and exact retry is idempotent',async()=>{
  const mapped=importFixture();
  assert.equal(prepareAvatarReviewImportPlan(mapped).ok,true);
  const database=syntheticYdb(),removed=[];
  const importer=createAvatarReviewYdbImporter(database.sql,{mediaStore:{delete:async key=>removed.push(key)}});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'AVATAR_REVIEW_BATCH_IMPORTED',inserted:1,unchanged:0,excluded:0,
    review_manifest_sha256:digest(JSON.stringify(mapped.review_manifest)),live_import_authorized:false});
  assert.equal(database.state.reviews[0].status,'pending');
  assert.equal(database.state.media[0].status,'linked');
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'AVATAR_REVIEW_BATCH_IMPORTED',inserted:0,unchanged:1,excluded:0,
    review_manifest_sha256:digest(JSON.stringify(mapped.review_manifest)),live_import_authorized:false});
  assert.deepEqual(removed,[]);
});

test('avatar YDB importer rolls back when reviewer is suspended and cleans only unreferenced new bytes',async()=>{
  const mapped=importFixture(),removed=[],database=syntheticYdb({suspended:true});
  const importer=createAvatarReviewYdbImporter(database.sql,{mediaStore:{delete:async key=>removed.push(key)}});
  assert.equal((await importer.importBatch(mapped)).code,'AVATAR_REVIEW_REVIEWER_SUSPENDED');
  assert.deepEqual(database.state,{reviews:[],media:[]});
  assert.deepEqual(removed,[imageKey(owner,currentId)]);
});

test('avatar import refuses edited, incomplete, duplicate, or live-authorized plans before opening YDB',async()=>{
  let begins=0;const sql=()=>{throw Error('unexpected query');};sql.begin=async()=>{begins++;throw Error('unexpected transaction');};
  const importer=createAvatarReviewYdbImporter(sql,{mediaStore:{delete:async()=>{}}});
  for(const [mutate,code] of [
    [value=>{value.live_import_authorized=true;},'INVALID_AVATAR_REVIEW_IMPORT_PLAN'],
    [value=>{value.reviews[0].status='approved';},'INVALID_AVATAR_REVIEW_TARGET_ROW'],
    [value=>{value.pending_media[0].user_id=reviewer;},'INVALID_AVATAR_REVIEW_MEDIA_ROW'],
    [value=>{value.review_manifest[0].reviewed_at='bad';},'INVALID_AVATAR_REVIEW_DECISION'],
    [value=>{value.source_receipts[0].current_request_match=false;},'AVATAR_REVIEW_DECISION_MISMATCH'],
  ]){const invalid=structuredClone(importFixture());mutate(invalid);assert.equal((await importer.importBatch(invalid)).code,code);}
  assert.equal(begins,0);
});

test('reviewed exclusions preserve receipts without reading or copying private media',async()=>{
  const rows=[queue(staleId,'superseded')];
  const mapped=await mapLegacyAvatarQueueWithMedia(rows,{profiles:profile(),reviewManifest:reviews(rows)});
  assert.equal(mapped.ok,true,JSON.stringify(mapped));
  assert.deepEqual(mapped.reviews,[]);assert.deepEqual(mapped.pending_media,[]);
  assert.equal(mapped.source_receipts[0].decision,'exclude');
  assert.equal(prepareAvatarReviewImportPlan(mapped).ok,true);
  assert.equal(prepareAvatarReviewImportPlan({...mapped,source_receipts:[]}).ok,false);
  const invalid=await mapLegacyAvatarQueueWithMedia(rows,{profiles:profile(staleId),reviewManifest:reviews(rows)});
  assert.equal(invalid.ok,false,'a current request cannot be excluded as stale');
});

test('501 reviewed avatar receipts import in bounded transactions and resume after interruption',async()=>{
  const rows=Array.from({length:501},(_,i)=>queue(
    `cccccccc-cccc-4ccc-8ccc-${(i+1).toString(16).padStart(12,'0')}`,'superseded'));
  const manifest=rows.map(row=>({queue_id:row.id,source_sha256:legacyAvatarQueueDigest(row),
    decision:'exclude',reason_code:'stale_not_current',reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}));
  const mapped=await mapLegacyAvatarQueueWithMedia(rows,{profiles:profile(),reviewManifest:manifest});
  assert.equal(mapped.ok,true);
  const database=syntheticYdb();let transactions=0;
  const sql=(...args)=>database.sql(...args);
  sql.begin=async callback=>{if(++transactions===2)throw Error('interrupted');return database.sql.begin(callback);};
  const importer=createAvatarReviewYdbImporter(sql,{mediaStore:{delete:async()=>{}}});
  const interrupted=await importer.importBatch(mapped);
  assert.equal(interrupted.ok,false);assert.equal(interrupted.completed_source_rows,500);
  const retry=await importer.importBatch(mapped);
  assert.equal(retry.ok,true);assert.equal(retry.excluded,501);assert.equal(transactions,4);
  const invalid=structuredClone(mapped);invalid.review_manifest.at(-1).source_sha256='0'.repeat(64);
  assert.equal((await importer.importBatch(invalid)).ok,false);assert.equal(transactions,4);
});

test('interrupted multi-batch avatar import retains staged files for retry',async()=>{
  const uid=i=>`bbbbbbbb-bbbb-4bbb-8bbb-${(i+1).toString(16).padStart(12,'0')}`;
  const qid=i=>`aaaaaaaa-aaaa-4aaa-8aaa-${(i+1).toString(16).padStart(12,'0')}`;
  const rows=Array.from({length:501},(_,i)=>({...queue(qid(i),'queued'),user_id:uid(i),
    image_path:`${uid(i)}/avatar_${uid(i)}_upload-1.webp`}));
  const profiles=rows.map(row=>({id:row.user_id,school_id:school,pending_avatar_request_id:row.id}));
  const manifest=rows.map(row=>({queue_id:row.id,source_sha256:legacyAvatarQueueDigest(row),decision:'retain',
    reason_code:null,reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}));
  const store={async put({userId,idempotencyKey,sourceSha256}){
    const t=idempotencyKey,id=`${t.slice(0,8)}-${t.slice(8,12)}-4${t.slice(13,16)}-8${t.slice(17,20)}-${t.slice(20,32)}`;
    return {key:`pending/${userId}/${id}.webp`,contentType:'image/webp',bytes:targetBytes.length,
      sha256:digest(targetBytes),sourceSha256,created:true,readbackVerified:true};
  },async get(){return targetBytes;},async delete(){throw Error('staged media must survive interruption');}};
  const mapped=await mapLegacyAvatarQueueWithMedia(rows,{profiles,reviewManifest:manifest,mediaStore:store,
    readSourceObject:async()=>({bytes:sourceBytes,contentType:'image/webp'})});
  assert.equal(mapped.ok,true);
  const database=syntheticYdb();let transactions=0,deletes=0;
  const sql=(...args)=>database.sql(...args);
  sql.begin=async callback=>{if(++transactions===2)throw Error('interrupted');return database.sql.begin(callback);};
  const importer=createAvatarReviewYdbImporter(sql,{mediaStore:{async delete(){deletes++;}}});
  const interrupted=await importer.importBatch(mapped);
  assert.equal(interrupted.completed_source_rows,500);assert.equal(interrupted.staged_media_preserved,true);
  assert.equal(deletes,0);
  const retry=await importer.importBatch(mapped);
  assert.equal(retry.ok,true);assert.equal(retry.inserted,1);assert.equal(retry.unchanged,500);
  assert.equal(database.state.reviews.length,501);
});
