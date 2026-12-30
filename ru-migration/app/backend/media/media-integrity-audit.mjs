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
        await tx`SELECT id,school_id,image_key,user_id FROM fam_listings LIMIT 60001;`,
        // Rejected reviews retain history, but their images are queued for deletion.
        await tx`SELECT id,school_id,image_key,user_id,status FROM fam_avatar_reviews WHERE status IN ('pending','approved') LIMIT 60001;`,
        await tx`SELECT idea_id,image_index,school_id,object_key AS image_key,user_id FROM fam_idea_images LIMIT 60001;`,
        await tx`SELECT user_id,avatar_url FROM fam_user_profiles WHERE avatar_url != '' LIMIT 60001;`,
      ];
      return results.map(result => result?.[0]);
    });
  } catch { return fail('MEDIA_AUDIT_DATABASE_UNAVAILABLE'); }
  if (!Array.isArray(rows) || rows.length !== 5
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
  for (const list of rows.slice(1, 4)) for (const row of list) {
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
  const approved = new Map(), profileOwners = new Set(), avatarLinks = [];
  for (const review of rows[2]) {
    if (typeof review.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(review.id)
      || !['pending','approved'].includes(review.status) || approved.has(review.id))
      return fail('MEDIA_AUDIT_INVALID_AVATAR_REVIEW');
    approved.set(review.id, review);
  }
  for (const profile of rows[4]) {
    const match = typeof profile.avatar_url === 'string'
      && /^\/api\/v1\/avatars\/([0-9a-f-]{36})\/photo$/.exec(profile.avatar_url);
    const review = match && approved.get(match[1]);
    if (!review || review.status !== 'approved' || review.user_id !== profile.user_id || profileOwners.has(profile.user_id))
      return fail('MEDIA_AUDIT_BROKEN_AVATAR_PROFILE');
    profileOwners.add(profile.user_id);
    avatarLinks.push(JSON.stringify([profile.user_id, review.id]));
  }
  // Include ownership and destination in the digest. Identical files attached
  // to different records must not compare equal after a restore.
  const links = [];
  for (const [kind, list] of [['listing',rows[1]], ['avatar',rows[2]], ['idea',rows[3]]]) {
    for (const row of list) {
      if (row.image_key === '') continue;
      const id = kind === 'idea' ? row.idea_id : row.id;
      if (typeof id !== 'string' || !id || typeof row.school_id !== 'string' || !row.school_id
          || (kind === 'idea' && (!Number.isSafeInteger(row.image_index) || row.image_index < 0)))
        return fail('MEDIA_AUDIT_INVALID_REFERENCE_ID');
      links.push(JSON.stringify([kind,id,row.school_id,row.user_id,row.image_key,
        kind === 'idea' ? row.image_index : kind === 'avatar' ? row.status : null]));
    }
  }
  const digest = createHash('sha256');
  for (const link of links.sort()) digest.update('link:').update(link).update('\n');
  for (const link of avatarLinks.sort()) digest.update('avatar:').update(link).update('\n');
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
