import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { isPrivateAccountMediaKey } from './account-media-keys.mjs';

const LIMIT = 60000;
const fail = code => ({ ok:false, code });
const hash = data => createHash('sha256').update(data).digest('hex');

// Run only with all writers and cleanup workers stopped. A database transaction
// cannot make an external object store atomic. The digest can be compared after restore.
export async function auditPrivateMedia({ sql, store, writersStopped = false } = {}) {
  if (writersStopped !== true || typeof sql?.begin !== 'function' || typeof store?.get !== 'function')
    return fail('MEDIA_AUDIT_REQUIRES_QUIESCED_WRITERS');
  let rows;
  try {
    rows = await sql.begin(async tx => {
      const results = [
        await tx`SELECT object_key,user_id,status FROM fam_pending_media LIMIT 60001;`,
        await tx`SELECT image_key,user_id FROM fam_listings LIMIT 60001;`,
        // Rejected reviews retain history, but their images are queued for deletion.
        await tx`SELECT image_key,user_id FROM fam_avatar_reviews WHERE status IN ('pending','approved') LIMIT 60001;`,
        await tx`SELECT object_key AS image_key,user_id FROM fam_idea_images LIMIT 60001;`,
      ];
      return results.map(result => result?.[0]);
    });
  } catch { return fail('MEDIA_AUDIT_DATABASE_UNAVAILABLE'); }
  if (!Array.isArray(rows) || rows.length !== 4
    || rows.some(list => !Array.isArray(list) || list.length > LIMIT))
    return fail('MEDIA_AUDIT_INCOMPLETE_INVENTORY');
  const objects = new Map(), references = new Set();
  for (const row of rows[0]) {
    const key = row?.object_key;
    if (typeof row?.user_id !== 'string' || !isPrivateAccountMediaKey(key, row.user_id) || !key.startsWith('pending/')
      || !['pending','linked'].includes(row.status) || objects.has(key))
      return fail('MEDIA_AUDIT_INVALID_UPLOAD');
    objects.set(key, row);
  }
  for (const list of rows.slice(1)) for (const row of list) {
    const key = row?.image_key;
    if (key === '') continue;
    if (typeof row?.user_id !== 'string' || !isPrivateAccountMediaKey(key, row.user_id) || !key.startsWith('pending/')
      || objects.get(key)?.user_id !== row.user_id || objects.get(key)?.status !== 'linked')
      return fail('MEDIA_AUDIT_BROKEN_REFERENCE');
    if (references.has(key)) return fail('MEDIA_AUDIT_DUPLICATE_REFERENCE');
    references.add(key);
  }
  for (const [key, row] of objects) if (row.status === 'linked' && !references.has(key))
    return fail('MEDIA_AUDIT_ORPHAN_LINK');
  const digest = createHash('sha256');
  for (const key of [...objects.keys()].sort()) {
    let bytes;
    try {
      bytes = await store.get(key);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 2 * 1024 * 1024) throw Error();
      const image = sharp(bytes, { limitInputPixels:20_000_000, failOn:'error' });
      const meta = await image.metadata();
      if (meta.format !== 'webp' || (meta.pages ?? 1) !== 1) throw Error();
      await image.raw().toBuffer();
    } catch { return fail('MEDIA_AUDIT_OBJECT_UNAVAILABLE_OR_INVALID'); }
    digest.update(key).update('\0').update(hash(bytes)).update('\n');
  }
  return { ok:true, objects:objects.size, referenced_objects:references.size, content_sha256:digest.digest('hex') };
}
