import { createHash, timingSafeEqual } from 'node:crypto';
import { inspectLegacyEventImage, mapLegacyEventImageBatch } from './legacy-event-image-migration.mjs';
import { sealSyntheticBackup, openSyntheticBackup } from './synthetic-backup-encryption.mjs';

// Separate from linked media: historical bucket objects can have no listing.
// Bounded synthetic archives only. Keep the key and ciphertext digest separately.
const hash = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const formats = Object.freeze({ 'image/jpeg':'jpg', 'image/png':'png', 'image/webp':'webp',
  'image/gif':'gif', 'image/avif':'avif' });
const fields = ['source_key','owner_id','target_key','content_type','size','sha256'];
const fail = code => ({ ok:false, code, live_cutover_authorized:false });
const MAX_BYTES = 8 * 1024 * 1024;
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const equalDigest = (a,b) => hex(a) && hex(b) && timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));

export function validSyntheticEventImageManifest(manifest, owners, digest, maxTotal = MAX_BYTES) {
  if (!Array.isArray(manifest) || manifest.length > 10000 || !(owners instanceof Set)
    || !Number.isSafeInteger(maxTotal) || maxTotal < 0 || maxTotal > 16*1024*1024*10000) return false;
  try { if (!equalDigest(hash(JSON.stringify(manifest)),digest)) return false; } catch { return false; }
  const seen = new Set(); let total = 0;
  for (const row of manifest) {
    if (!exact(row,fields) || typeof row.source_key !== 'string' || row.source_key.length > 1024
      || typeof row.owner_id !== 'string' || !new RegExp('^'+uuid+'$').test(row.owner_id)
      || !owners.has(row.owner_id) || !hex(row.sha256) || !Object.hasOwn(formats,row.content_type)
      || !Number.isSafeInteger(row.size) || row.size < 1 || row.size > 16*1024*1024
      || (total += row.size) > maxTotal) return false;
    const parts = row.source_key.split('/');
    if (parts.length < 2 || parts.length > 12 || parts[0].toLowerCase() !== row.owner_id
      || parts.slice(1).some(p => !p || p === '.' || p === '..' || p.length > 160 || p.normalize('NFC') !== p)
      || /[\\%?#\u0000-\u001f\u007f]/u.test(row.source_key)) return false;
    const expected = 'legacy-event-images/'+row.owner_id+'/'+hash(row.source_key).slice(0,20)+'-'+row.sha256+'.'+formats[row.content_type];
    if (row.target_key !== expected || seen.has(expected)) return false;
    seen.add(expected);
  }
  return true;
}

// Restrict the storage adapter to the independently verified inventory.
export function createSyntheticEventImageAccess({manifest, manifestSha256, targetProfileIds, store} = {}) {
  if (!validSyntheticEventImageManifest(manifest,targetProfileIds,manifestSha256,16*1024*1024*10000) || typeof store?.getArchivedEventImage !== 'function'
    || typeof store?.putArchivedEventImage !== 'function') throw new TypeError('verified event image inventory required');
  const refs = new Map(manifest.map(row => [row.target_key,{...row}]));
  const requireRef = key => { const row = refs.get(key); if (!row) throw new TypeError('unknown event image'); return row; };
  return Object.freeze({
    async readObject(key) {
      const row = requireRef(key);
      return store.getArchivedEventImage(row.owner_id,key.split('/').at(-1));
    },
    async putArchivedEventImage(image) {
      const row = requireRef(image?.target_key);
      if (fields.some(field => image[field] !== row[field])) throw new TypeError('event image reference mismatch');
      return store.putArchivedEventImage(image);
    },
  });
}

export async function validateSyntheticEventImage(row, bytes, owners) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== row.size || hash(bytes) !== row.sha256) return null;
  const mapped = await mapLegacyEventImageBatch([{ key:row.source_key, bytes }], {
    targetProfileIds:owners, inspectImage:inspectLegacyEventImage, maxBytes:16*1024*1024, maxTotalBytes:16*1024*1024,
  });
  if (!mapped.ok || fields.some(key => mapped.images[0][key] !== row[key])) return null;
  return mapped.images[0];
}

export async function sealSyntheticEventImageBackup({ manifest, manifestSha256, targetProfileIds, readObject, key } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== 32 || typeof readObject !== 'function'
    || !validSyntheticEventImageManifest(manifest,targetProfileIds,manifestSha256)) return fail('INVALID_EVENT_IMAGE_BACKUP_INPUT');
  try {
    const objects = [];
    for (const row of manifest) {
      const bytes = await readObject(row.target_key);
      if (!await validateSyntheticEventImage(row,bytes,targetProfileIds)) return fail('EVENT_IMAGE_BACKUP_OBJECT_MISMATCH');
      objects.push(bytes.toString('base64'));
    }
    const payload = Buffer.from(JSON.stringify({version:1,manifest,manifest_sha256:manifestSha256,objects}));
    const sealed = sealSyntheticBackup(payload,key,'media');
    return sealed.ok ? {...sealed,sha256:hash(sealed.bytes)} : sealed;
  } catch { return fail('EVENT_IMAGE_BACKUP_READ_FAILED'); }
}

export async function decodeSyntheticEventImageBackup({ bytes, sha256, key, targetProfileIds } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 12*1024*1024+64 || !equalDigest(hash(bytes),sha256))
    return fail('INVALID_EVENT_IMAGE_RESTORE_INPUT');
  const opened = openSyntheticBackup(bytes,key,'media');
  if (!opened.ok) return opened;
  try {
    const payload = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if (!exact(payload,['version','manifest','manifest_sha256','objects']) || payload.version !== 1
      || !validSyntheticEventImageManifest(payload.manifest,targetProfileIds,payload.manifest_sha256)
      || !Array.isArray(payload.objects) || payload.objects.length !== payload.manifest.length)
      return fail('INVALID_EVENT_IMAGE_RESTORE_FORMAT');
    const images = [];
    for (let i=0;i<payload.manifest.length;i++) {
      const row = payload.manifest[i], encoded = payload.objects[i];
      if (typeof encoded !== 'string' || encoded.length !== 4*Math.ceil(row.size/3)) return fail('INVALID_EVENT_IMAGE_RESTORE_FORMAT');
      const data = Buffer.from(encoded,'base64');
      if (data.toString('base64') !== encoded) return fail('INVALID_EVENT_IMAGE_RESTORE_FORMAT');
      const image = await validateSyntheticEventImage(row,data,targetProfileIds);
      if (!image) return fail('EVENT_IMAGE_RESTORE_OBJECT_MISMATCH');
      images.push(image);
    }
    return {ok:true,images,manifest:payload.manifest,manifest_sha256:payload.manifest_sha256,live_cutover_authorized:false};
  } catch { return fail('INVALID_EVENT_IMAGE_RESTORE_FORMAT'); }
}

export async function restoreSyntheticEventImageBackup({ bytes, sha256, key, targetProfileIds,
  readObject, putArchivedEventImage } = {}) {
  if (typeof readObject !== 'function' || typeof putArchivedEventImage !== 'function')
    return fail('INVALID_EVENT_IMAGE_RESTORE_INPUT');
  const decoded = await decodeSyntheticEventImageBackup({bytes,sha256,key,targetProfileIds});
  if (!decoded.ok) return decoded;
  const {images} = decoded;
  let created = 0;
  try {
    const matches = (data,image) => Buffer.isBuffer(data) && data.length === image.size && hash(data) === image.sha256;
    // Check all destinations before writing anything. A conditional writer must
    // reject a conflicting object created after this check.
    for (const image of images) {
      const current = await readObject(image.target_key);
      if (current !== null && !matches(current,image)) return fail('EVENT_IMAGE_RESTORE_CONFLICT');
    }
    for (const image of images) {
      const current = await readObject(image.target_key);
      if (current === null) {
        const receipt = await putArchivedEventImage(image);
        if (receipt?.target_key !== image.target_key || receipt.owner_id !== image.owner_id
          || receipt.sha256 !== image.sha256 || typeof receipt.created !== 'boolean')
          return {...fail('EVENT_IMAGE_RESTORE_RECEIPT_MISMATCH'),objects_created:created};
        if (receipt.created) created++;
      } else if (!matches(current,image)) return {...fail('EVENT_IMAGE_RESTORE_CONFLICT'),objects_created:created};
      if (!matches(await readObject(image.target_key),image))
        return {...fail('EVENT_IMAGE_RESTORE_READBACK_FAILED'),objects_created:created};
    }
    return {ok:true,code:'SYNTHETIC_EVENT_IMAGES_RESTORED',objects_created:created,
      objects_verified:images.length,live_cutover_authorized:false};
  } catch { return {...fail('EVENT_IMAGE_RESTORE_INTERRUPTED'),objects_created:created}; }
}
