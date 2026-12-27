import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { mapLegacyEventImageBatch, inspectLegacyEventImage } from './legacy-event-image-migration.mjs';
import { sealSyntheticChunkedEventImages, decodeSyntheticChunkedEventImages,
  verifySyntheticChunkedEventImages, restoreSyntheticChunkedEventImages } from './synthetic-chunked-event-images.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
test('large historical images use verified encrypted parts and resume safely', async () => {
  const owner = '11111111-1111-4111-8111-111111111111', owners = new Set([owner]), key = randomBytes(32);
  const bytes = await sharp(randomBytes(1800*1700*3),{raw:{width:1800,height:1700,channels:3}}).png().toBuffer();
  assert.ok(bytes.length > 8*1024*1024 && bytes.length < 16*1024*1024);
  const plan = await mapLegacyEventImageBatch([{key:owner+'/old/large.png',bytes}],{
    targetProfileIds:owners,inspectImage:inspectLegacyEventImage,maxBytes:16*1024*1024,maxTotalBytes:16*1024*1024});
  assert.equal(plan.ok,true);
  const manifest = plan.images.map(({bytes,...row})=>row);
  const parts = new Map(), target = new Map();
  const sealed = await sealSyntheticChunkedEventImages({manifest,manifestSha256:hash(JSON.stringify(manifest)),
    targetProfileIds:owners,key,readObject:async()=>bytes,
    putPartIfAbsent:async(sha,data)=>{if(!parts.has(sha))parts.set(sha,Buffer.from(data));},
    readPart:async sha=>parts.get(sha)??null});
  assert.equal(sealed.ok,true);
  assert.ok(parts.size >= 3);
  const options = {...sealed,key,targetProfileIds:owners,readPart:async sha=>parts.get(sha)??null,
    readObject:async k=>target.get(k)??null,putArchivedEventImage:async image=>{
      if(target.has(image.target_key))throw Error('conflict');
      target.set(image.target_key,Buffer.from(image.bytes));
      return {target_key:image.target_key,owner_id:image.owner_id,sha256:image.sha256,created:true};
    }};
  assert.equal(decodeSyntheticChunkedEventImages(options).manifest_sha256,hash(JSON.stringify(manifest)));
  assert.equal(decodeSyntheticChunkedEventImages({...options,targetProfileIds:new Set()}).ok,false);
  assert.equal((await verifySyntheticChunkedEventImages(options)).ok,true);
  const part = parts.keys().next().value, original = parts.get(part);
  parts.set(part,Buffer.alloc(original.length));
  assert.equal((await restoreSyntheticChunkedEventImages(options)).ok,false);
  assert.equal(target.size,0);
  parts.set(part,original);
  assert.equal((await restoreSyntheticChunkedEventImages(options)).objects_created,1);
  assert.deepEqual(target.get(manifest[0].target_key),bytes);
  assert.equal((await restoreSyntheticChunkedEventImages(options)).objects_created,0);
});
