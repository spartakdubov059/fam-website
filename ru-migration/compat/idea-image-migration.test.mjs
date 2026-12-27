import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mapLegacyIdeaImages} from './idea-image-migration.mjs';

const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ideaId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const imageId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const profiles=[{user_id:user,school_id:'school-synthetic'}];
const idea=(image_paths=[`${user}/idea_${imageId}.jpg`])=>({id:ideaId,user_id:user,school_id:'school-synthetic',
  created_at:'2026-11-27T08:59:58.123456Z',image_paths});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixtures({failAt=Infinity,failCleanup=false}={}){
  const sourceBytes=Buffer.from('synthetic-jpeg-source');const objects=new Map();let calls=0;
  const mediaStore={
    async put({userId,bytes,sourceSha256,idempotencyKey}){
      calls++;if(calls===failAt)throw new Error('synthetic target failure');
      const key=`pending/${userId}/dddddddd-dddd-4ddd-8ddd-${idempotencyKey.slice(20,32)}.webp`;
      const target=Buffer.from(`webp:${bytes.toString()}`);objects.set(key,target);
      return {key,contentType:'image/webp',bytes:target.length,sha256:hash(target),sourceSha256,created:true};
    },
    async get(key){return objects.get(key);},
    async delete(key){if(failCleanup)throw new Error('synthetic cleanup failure');objects.delete(key);},
  };
  return {sourceBytes,objects,mediaStore,readSourceObject:async ({bucket,key,userId})=>{
    assert.equal(bucket,'idea-images');assert.equal(userId,user);assert.match(key,new RegExp(`^${user}/idea_`));
    return {bytes:sourceBytes,contentType:'image/jpeg'};
  }};
}

test('copies owner-scoped idea images to a private target and always requires RU review',async()=>{
  const f=fixtures();const result=await mapLegacyIdeaImages([idea()],{profiles,readSourceObject:f.readSourceObject,mediaStore:f.mediaStore});
  assert.equal(result.ok,true);assert.equal(result.live_import_authorized,false);
  assert.equal(result.idea_images.length,1);assert.equal(result.idea_images[0].idea_id,ideaId);
  assert.equal(result.idea_images[0].image_index,0);assert.equal(result.idea_images[0].school_id,'school-synthetic');
  assert.deepEqual(Object.keys(result.idea_images[0]),['idea_id','image_index','object_key','user_id','school_id','created_at']);
  assert.equal(result.image_integrity[0].source_sha256,hash(f.sourceBytes));
  assert.equal(result.image_integrity[0].source_key_sha256,hash(Buffer.from(`${user}/idea_${imageId}.jpg`)));
  assert.equal(result.image_integrity[0].target_sha256,hash(await f.mediaStore.get(result.idea_images[0].object_key)));
  assert.equal(result.image_integrity[0].byte_length,result.idea_images[0].object_key?Buffer.byteLength(`webp:${f.sourceBytes}`):0);
  assert.equal(result.pending_media[0].status,'linked');
  assert.deepEqual(result.idea_review_states,[{idea_id:ideaId,image_status:'pending',ai_status:'pending'}]);
  assert.equal(result.idea_images[0].object_key.startsWith(`pending/${user}/`),true);
});

test('preserves a rejected text moderation state while importing its image for a separate review',async()=>{
  const f=fixtures();const result=await mapLegacyIdeaImages([{...idea(),ai_status:'rejected'}],
    {profiles,readSourceObject:f.readSourceObject,mediaStore:f.mediaStore});
  assert.equal(result.ok,true);
  assert.deepEqual(result.idea_review_states,[{idea_id:ideaId,image_status:'pending',ai_status:'rejected'}]);
});

test('retains a target object when the store response fails validation',async()=>{
  const f=fixtures();const original=f.mediaStore.put;
  f.mediaStore.put=async input=>({...await original(input),sha256:'bad'});
  const result=await mapLegacyIdeaImages([idea()],{profiles,readSourceObject:f.readSourceObject,mediaStore:f.mediaStore});
  assert.equal(result.code,'IDEA_IMAGE_TRANSFER_FAILED');assert.equal(result.staged_media_may_remain,true);
  assert.equal(f.objects.size,1);
});

test('rejects wrong owners, unsafe keys, duplicated paths and over-limit attachment lists before reading objects',async()=>{
  const f=fixtures();let reads=0;const read=async input=>{reads++;return f.readSourceObject(input);};
  for(const bad of [
    [{...idea(),user_id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}],
    [idea([`${user}/../other.jpg`])],
    [idea([`${user}/idea_${imageId}.jpg`,`${user}/idea_${imageId}.jpg`])],
    [idea(Array(4).fill(`${user}/idea_${imageId}.jpg`))],
  ])assert.notEqual((await mapLegacyIdeaImages(bad,{profiles,readSourceObject:read,mediaStore:f.mediaStore})).ok,true);
  assert.equal(reads,0);
});

test('rejects content-type mismatch and retains copies after a later transfer error',async()=>{
  const f=fixtures();
  const invalid=await mapLegacyIdeaImages([idea()],{profiles,readSourceObject:async()=>({bytes:f.sourceBytes,contentType:'image/png'}),mediaStore:f.mediaStore});
  assert.equal(invalid.code,'IDEA_IMAGE_TRANSFER_FAILED');assert.equal(f.objects.size,0);
  const twoImages=idea([`${user}/idea_${imageId}.jpg`,`${user}/idea_dddddddd-dddd-4ddd-8ddd-dddddddddddd.png`]);
  const broken=fixtures({failAt:2});
  const result=await mapLegacyIdeaImages([twoImages],{profiles,readSourceObject:async ({key})=>({bytes:broken.sourceBytes,
    contentType:key.endsWith('.png')?'image/png':'image/jpeg'}),mediaStore:broken.mediaStore});
  assert.equal(result.code,'IDEA_IMAGE_TRANSFER_FAILED');assert.equal(result.staged_media_may_remain,true);assert.equal(broken.objects.size,1);
});

test('preserves staged objects without attempting unleased cleanup',async()=>{
  const f=fixtures({failAt:2,failCleanup:true});
  const paths=[`${user}/idea_${imageId}.jpg`,`${user}/idea_dddddddd-dddd-4ddd-8ddd-dddddddddddd.jpg`];
  const result=await mapLegacyIdeaImages([idea(paths)],{profiles,readSourceObject:f.readSourceObject,mediaStore:f.mediaStore});
  assert.equal(result.code,'IDEA_IMAGE_TRANSFER_FAILED');assert.equal(result.staged_media_may_remain,true);assert.equal(f.objects.size,1);
});
