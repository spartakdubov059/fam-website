import { createHash, timingSafeEqual } from 'node:crypto';
import { sealSyntheticBackup, openSyntheticBackup } from './synthetic-backup-encryption.mjs';
import { validSyntheticEventImageManifest, validateSyntheticEventImage } from './synthetic-event-image-backup.mjs';

const CHUNK = 4*1024*1024, IMAGE = 16*1024*1024, TOTAL = IMAGE*10000;
const hash = b => createHash('sha256').update(b).digest('hex');
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const digestMatches = (bytes,sha) => Buffer.isBuffer(bytes) && hex(sha)
  && timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(sha,'hex'));
const exact = (obj,keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k=>Object.hasOwn(obj,k));
const fail = code => ({ok:false,code,live_cutover_authorized:false});
const validKey = key => Buffer.isBuffer(key) && key.length === 32;

// Parts are encrypted separately. The authenticated root binds every part to
// its position and owner. Keep its digest and the key outside the part store.
export async function sealSyntheticChunkedEventImages({manifest,manifestSha256,targetProfileIds,
  readObject,putPartIfAbsent,readPart,key} = {}) {
  if (!validKey(key) || !validSyntheticEventImageManifest(manifest,targetProfileIds,manifestSha256,TOTAL)
    || [readObject,putPartIfAbsent,readPart].some(fn=>typeof fn !== 'function')) return fail('INVALID_CHUNKED_IMAGE_INPUT');
  try {
    const parts = [];
    for (const row of manifest) {
      const bytes = await readObject(row.target_key);
      if (!await validateSyntheticEventImage(row,bytes,targetProfileIds)) return fail('CHUNKED_IMAGE_SOURCE_MISMATCH');
      const imageParts = [];
      for (let offset=0;offset<bytes.length;offset+=CHUNK) {
        const sealed = sealSyntheticBackup(bytes.subarray(offset,offset+CHUNK),key,'media');
        if (!sealed.ok) return sealed;
        const sha256 = hash(sealed.bytes);
        await putPartIfAbsent(sha256,sealed.bytes);
        const readback = await readPart(sha256);
        if (!digestMatches(readback,sha256)) return fail('CHUNKED_IMAGE_PART_WRITE_UNVERIFIED');
        imageParts.push(sha256);
      }
      parts.push(imageParts);
    }
    const root = sealSyntheticBackup(Buffer.from(JSON.stringify({version:1,manifest,
      manifest_sha256:manifestSha256,parts})),key,'media');
    return root.ok ? {...root,sha256:hash(root.bytes)} : root;
  } catch { return fail('CHUNKED_IMAGE_BACKUP_INTERRUPTED'); }
}

export function decodeSyntheticChunkedEventImages({bytes,sha256,key,targetProfileIds} = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 12*1024*1024+64 || !digestMatches(bytes,sha256))
    return fail('INVALID_CHUNKED_IMAGE_ROOT');
  const opened = openSyntheticBackup(bytes,key,'media');
  if (!opened.ok) return opened;
  try {
    const root = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if (!exact(root,['version','manifest','manifest_sha256','parts']) || root.version !== 1
      || !validSyntheticEventImageManifest(root.manifest,targetProfileIds,root.manifest_sha256,TOTAL)
      || !Array.isArray(root.parts) || root.parts.length !== root.manifest.length)
      return fail('INVALID_CHUNKED_IMAGE_ROOT');
    const seen = new Set();
    for (let i=0;i<root.parts.length;i++) {
      const parts = root.parts[i];
      if (!Array.isArray(parts) || parts.length !== Math.ceil(root.manifest[i].size/CHUNK))
        return fail('INVALID_CHUNKED_IMAGE_PARTS');
      for (const part of parts) {
        if (!hex(part) || seen.has(part)) return fail('INVALID_CHUNKED_IMAGE_PARTS');
        seen.add(part);
      }
    }
    return {ok:true,manifest:root.manifest,manifest_sha256:root.manifest_sha256,parts:root.parts,
      live_cutover_authorized:false};
  } catch { return fail('INVALID_CHUNKED_IMAGE_ROOT'); }
}

async function readImage(root,index,key,readPart,owners) {
  const row = root.manifest[index], chunks = [];
  for (let i=0;i<root.parts[index].length;i++) {
    const sha = root.parts[index][i], sealed = await readPart(sha);
    if (!Buffer.isBuffer(sealed) || sealed.length > CHUNK+64 || !digestMatches(sealed,sha)) return null;
    const opened = openSyntheticBackup(sealed,key,'media');
    if (!opened.ok || opened.bytes.length !== Math.min(CHUNK,row.size-i*CHUNK)) return null;
    chunks.push(opened.bytes);
  }
  return validateSyntheticEventImage(row,Buffer.concat(chunks),owners);
}

// Check every part and destination before writing. Memory is bounded by one
// image. Re-read and verify parts again during restore to detect changed storage.
export async function verifySyntheticChunkedEventImages(options = {}) {
  const root = decodeSyntheticChunkedEventImages(options);
  if (!root.ok || typeof options.readPart !== 'function') return fail('INVALID_CHUNKED_IMAGE_VERIFY');
  try {
    for (let i=0;i<root.manifest.length;i++)
      if (!await readImage(root,i,options.key,options.readPart,options.targetProfileIds))
        return fail('CHUNKED_IMAGE_PART_MISMATCH');
    return {ok:true,object_count:root.manifest.length,live_cutover_authorized:false};
  } catch { return fail('CHUNKED_IMAGE_PART_READ_FAILED'); }
}

export async function restoreSyntheticChunkedEventImages(options = {}) {
  const root = decodeSyntheticChunkedEventImages(options);
  const {key,readPart,targetProfileIds,readObject,putArchivedEventImage} = options;
  if (!root.ok || [readPart,readObject,putArchivedEventImage].some(fn=>typeof fn !== 'function'))
    return fail('INVALID_CHUNKED_IMAGE_RESTORE');
  let created = 0;
  try {
    const matches = (bytes,row) => Buffer.isBuffer(bytes) && bytes.length === row.size && hash(bytes) === row.sha256;
    for (let i=0;i<root.manifest.length;i++) {
      if (!await readImage(root,i,key,readPart,targetProfileIds)) return fail('CHUNKED_IMAGE_PART_MISMATCH');
      const row = root.manifest[i], current = await readObject(row.target_key);
      if (current !== null && !matches(current,row)) return fail('CHUNKED_IMAGE_RESTORE_CONFLICT');
    }
    for (let i=0;i<root.manifest.length;i++) {
      const image = await readImage(root,i,key,readPart,targetProfileIds);
      if (!image) return {...fail('CHUNKED_IMAGE_PART_MISMATCH'),objects_created:created};
      const current = await readObject(image.target_key);
      if (current === null) {
        const receipt = await putArchivedEventImage(image);
        if (receipt?.target_key !== image.target_key || receipt.owner_id !== image.owner_id
          || receipt.sha256 !== image.sha256 || typeof receipt.created !== 'boolean')
          return {...fail('CHUNKED_IMAGE_RECEIPT_MISMATCH'),objects_created:created};
        if (receipt.created) created++;
      } else if (!matches(current,image)) return {...fail('CHUNKED_IMAGE_RESTORE_CONFLICT'),objects_created:created};
      if (!matches(await readObject(image.target_key),image))
        return {...fail('CHUNKED_IMAGE_READBACK_FAILED'),objects_created:created};
    }
    return {ok:true,objects_created:created,objects_verified:root.manifest.length,live_cutover_authorized:false};
  } catch { return {...fail('CHUNKED_IMAGE_RESTORE_INTERRUPTED'),objects_created:created}; }
}
