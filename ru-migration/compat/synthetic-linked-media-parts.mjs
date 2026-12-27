import { createHash, timingSafeEqual } from 'node:crypto';
import { sealSyntheticBackup, openSyntheticBackup } from './synthetic-backup-encryption.mjs';
import { syntheticLinkedMediaManifest, validLinkedMediaBytes } from './synthetic-linked-media-backup.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const matches = (b,sha) => Buffer.isBuffer(b) && hex(sha)
  && timingSafeEqual(Buffer.from(hash(b),'hex'),Buffer.from(sha,'hex'));
const fail = code => ({ok:false,code,live_cutover_authorized:false});
const exact = (obj,keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(k=>Object.hasOwn(obj,k));
const keyValid = key => Buffer.isBuffer(key) && key.length === 32;

// Each private WebP is independently encrypted. The root binds the ordered
// ciphertext hashes to the verified records and media manifest.
export async function sealSyntheticLinkedMediaParts(input,{key,readObject,putPartIfAbsent,readPart}={}) {
  const manifest = syntheticLinkedMediaManifest(input,{chunked:true});
  if (!manifest.ok || !keyValid(key) || [readObject,putPartIfAbsent,readPart].some(fn=>typeof fn !== 'function'))
    return fail('INVALID_LINKED_MEDIA_PARTS_INPUT');
  try {
    const parts = [];
    for (const ref of manifest.refs) {
      const bytes = await readObject(ref.key);
      if (!validLinkedMediaBytes(bytes,ref)) return fail('LINKED_MEDIA_OBJECT_MISMATCH');
      const sealed = sealSyntheticBackup(bytes,key,'media');
      if (!sealed.ok) return sealed;
      const sha = hash(sealed.bytes);
      await putPartIfAbsent(sha,sealed.bytes);
      if (!matches(await readPart(sha),sha)) return fail('LINKED_MEDIA_PART_WRITE_UNVERIFIED');
      parts.push(sha);
    }
    const root = sealSyntheticBackup(Buffer.from(JSON.stringify({version:1,
      manifest_digest:manifest.manifest_digest,parts})),key,'media');
    return root.ok ? {...root,sha256:hash(root.bytes)} : root;
  } catch { return fail('LINKED_MEDIA_PARTS_BACKUP_INTERRUPTED'); }
}

export function decodeSyntheticLinkedMediaParts({bytes,sha256,key,input}={}) {
  const manifest = syntheticLinkedMediaManifest(input,{chunked:true});
  if (!manifest.ok || !Buffer.isBuffer(bytes) || bytes.length > 12*1024*1024+64 || !matches(bytes,sha256))
    return fail('INVALID_LINKED_MEDIA_PARTS_ROOT');
  const opened = openSyntheticBackup(bytes,key,'media');
  if (!opened.ok) return opened;
  try {
    const root = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    if (!exact(root,['version','manifest_digest','parts']) || root.version !== 1
      || root.manifest_digest !== manifest.manifest_digest || !Array.isArray(root.parts)
      || root.parts.length !== manifest.refs.length || root.parts.some(p=>!hex(p))
      || new Set(root.parts).size !== root.parts.length) return fail('LINKED_MEDIA_PARTS_MANIFEST_MISMATCH');
    return {ok:true,refs:manifest.refs,parts:root.parts,live_cutover_authorized:false};
  } catch { return fail('INVALID_LINKED_MEDIA_PARTS_ROOT'); }
}

async function readVerifiedPart(root,index,key,readPart) {
  const sha = root.parts[index], sealed = await readPart(sha);
  if (!Buffer.isBuffer(sealed) || sealed.length > 2*1024*1024+64 || !matches(sealed,sha)) return null;
  const opened = openSyntheticBackup(sealed,key,'media');
  return opened.ok && validLinkedMediaBytes(opened.bytes,root.refs[index]) ? opened.bytes : null;
}

export async function verifySyntheticLinkedMediaParts(options={}) {
  const root = decodeSyntheticLinkedMediaParts(options);
  if (!root.ok || typeof options.readPart !== 'function') return fail('INVALID_LINKED_MEDIA_PARTS_VERIFY');
  try {
    for (let i=0;i<root.refs.length;i++)
      if (!await readVerifiedPart(root,i,options.key,options.readPart)) return fail('LINKED_MEDIA_PART_MISMATCH');
    return {ok:true,object_count:root.refs.length,live_cutover_authorized:false};
  } catch { return fail('LINKED_MEDIA_PART_READ_FAILED'); }
}

export async function restoreSyntheticLinkedMediaParts(options={}) {
  const root = decodeSyntheticLinkedMediaParts(options);
  const {key,readPart,readObject,putIfAbsent} = options;
  if (!root.ok || [readPart,readObject,putIfAbsent].some(fn=>typeof fn !== 'function'))
    return fail('INVALID_LINKED_MEDIA_PARTS_RESTORE');
  let created = 0;
  try {
    for (let i=0;i<root.refs.length;i++) {
      if (!await readVerifiedPart(root,i,key,readPart)) return fail('LINKED_MEDIA_PART_MISMATCH');
      const existing = await readObject(root.refs[i].key);
      if (existing !== null && !validLinkedMediaBytes(existing,root.refs[i])) return fail('LINKED_MEDIA_RESTORE_CONFLICT');
    }
    for (let i=0;i<root.refs.length;i++) {
      const ref = root.refs[i], bytes = await readVerifiedPart(root,i,key,readPart);
      if (!bytes) return {...fail('LINKED_MEDIA_PART_MISMATCH'),created};
      const existing = await readObject(ref.key);
      if (existing === null) {
        const receipt = await putIfAbsent(ref.key,bytes);
        if (receipt === true || receipt?.created === true) created++;
      } else if (!validLinkedMediaBytes(existing,ref)) return {...fail('LINKED_MEDIA_RESTORE_CONFLICT'),created};
      if (!validLinkedMediaBytes(await readObject(ref.key),ref)) return {...fail('LINKED_MEDIA_READBACK_FAILED'),created};
    }
    return {ok:true,created,verified:root.refs.length,live_cutover_authorized:false};
  } catch { return {...fail('LINKED_MEDIA_RESTORE_FAILED'),created}; }
}
