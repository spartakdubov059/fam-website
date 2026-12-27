import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { importLegacyEventImageBatch } from './legacy-event-image-import.mjs';
import { inspectLegacyEventImage } from './legacy-event-image-migration.mjs';
import { createSyntheticEventImageAccess, sealSyntheticEventImageBackup, restoreSyntheticEventImageBackup } from './synthetic-event-image-backup.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const owner = '11111111-1111-4111-8111-111111111111';
test('historical images survive encrypted backup, conflict refusal and interrupted restore', async () => {
  const png = await sharp({create:{width:8,height:8,channels:3,background:'#345678'}}).png().toBuffer();
  const owners = new Set([owner]), source = new Map(), target = new Map(), key = randomBytes(32);
  const writer = store => async image => {
    const old = store.get(image.target_key);
    if (old && !old.equals(image.bytes)) throw Error('conflict');
    if (!old) store.set(image.target_key, Buffer.from(image.bytes));
    return {target_key:image.target_key,owner_id:image.owner_id,sha256:image.sha256,created:!old};
  };
  const imported = await importLegacyEventImageBatch([
    {key:owner+'/old/one.png',bytes:png}, {key:owner+'/old/two.png',bytes:png},
  ], {targetProfileIds:owners,inspectImage:inspectLegacyEventImage,maxBytes:1024*1024,
    maxTotalBytes:1024*1024,putArchivedEventImage:writer(source)});
  assert.equal(imported.ok,true);
  const config = {manifest:imported.manifest,manifestSha256:hash(JSON.stringify(imported.manifest)),
    targetProfileIds:owners,key,readObject:async k=>source.get(k)??null};
  const access = createSyntheticEventImageAccess({...config,store:{
    getArchivedEventImage:async (ownerId,id)=>source.get('legacy-event-images/'+ownerId+'/'+id)??null,
    putArchivedEventImage:writer(source),
  }});
  await assert.rejects(access.readObject('legacy-event-images/other'),/unknown event image/);
  assert.deepEqual(await access.readObject(imported.manifest[0].target_key),png);
  const sealed = await sealSyntheticEventImageBackup(config);
  assert.equal(sealed.ok,true);
  assert.equal(sealed.bytes.includes(Buffer.from(owner)),false);
  assert.equal((await sealSyntheticEventImageBackup({...config,manifest:config.manifest.slice(1)})).ok,false);
  const restore = {bytes:sealed.bytes,sha256:sealed.sha256,key,targetProfileIds:owners,
    readObject:async k=>target.get(k)??null,putArchivedEventImage:writer(target)};
  assert.equal((await restoreSyntheticEventImageBackup({...restore,targetProfileIds:new Set()})).ok,false);
  const corrupted = Buffer.from(sealed.bytes); corrupted[corrupted.length-1]^=1;
  assert.equal((await restoreSyntheticEventImageBackup({...restore,bytes:corrupted})).ok,false);
  const firstKey = imported.manifest[0].target_key;
  target.set(firstKey,Buffer.from('different'));
  assert.equal((await restoreSyntheticEventImageBackup(restore)).code,'EVENT_IMAGE_RESTORE_CONFLICT');
  assert.equal(target.size,1);
  target.delete(firstKey);
  let writes = 0;
  const interrupted = await restoreSyntheticEventImageBackup({...restore,async putArchivedEventImage(image) {
    if (++writes===2) throw Error('interrupted');
    return writer(target)(image);
  }});
  assert.equal(interrupted.objects_created,1);
  const resumed = await restoreSyntheticEventImageBackup(restore);
  assert.equal(resumed.objects_created,1);
  assert.equal(resumed.objects_verified,2);
  assert.deepEqual(target,source);
  assert.equal((await restoreSyntheticEventImageBackup(restore)).objects_created,0);
});
