import { readStableLegacyImage } from './stable-legacy-image-read.mjs';
import { createHash, createHmac } from 'node:crypto';
import { legacyEventRowDigest, mapLegacyEvents } from './legacy-event-migration.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
const MAX_TARGET_BYTES = 2 * 1024 * 1024;
const MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => Object.freeze({ ok: false, code, live_cutover_authorized: false });

function parseEventImageUrl(value, { sourceOrigin, organizerId } = {}) {
  if (typeof value !== 'string' || value.length > 2048 || typeof sourceOrigin !== 'string' || !UUID.test(organizerId ?? '')) return null;
  let base, url;
  try { base = new URL(sourceOrigin); url = new URL(value); } catch { return null; }
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash
      || url.protocol !== 'https:' || url.origin !== base.origin || url.search || url.hash || url.username || url.password) return null;
  const marker = '/storage/v1/object/public/event-images/';
  if (!url.pathname.startsWith(marker)) return null;
  let key;
  try { key = decodeURIComponent(url.pathname.slice(marker.length)); } catch { return null; }
  const parts = key.split('/');
  if (parts.length < 2 || parts.length > 12 || parts[0].toLowerCase() !== organizerId.toLowerCase()
      || key.length > 512 || key.includes('\\') || parts.some(part => !part || part === '.' || part === '..'
        || /[\u0000-\u001f\u007f]/u.test(part) || part.normalize('NFC') !== part)) return null;
  return { bucket: 'event-images', key };
}

/** Copies one explicitly reviewed event photo into the ordinary private listing-media pipeline. */
export async function stageLegacyEventMedia(event, { reviewDecision, targetUserId, sourceOrigin, readSourceObject, mediaStore } = {}) {
  if (!event || !UUID.test(event.id ?? '') || !UUID.test(event.organizer_id ?? '') || !UUID.test(targetUserId ?? '')
      || typeof event.image_url !== 'string' || typeof event.created_at !== 'string'
      || reviewDecision?.source_digest !== legacyEventRowDigest(event) || reviewDecision?.target_user_id !== targetUserId
      || reviewDecision?.image_disposition !== 'private_media_verified'
      || typeof readSourceObject !== 'function' || typeof mediaStore?.put !== 'function'
      || typeof mediaStore?.get !== 'function') return fail('INVALID_LEGACY_EVENT_MEDIA_INPUT');
  const reviewPreflight = mapLegacyEvents([event], [reviewDecision], { existingListingIds: new Set(), eventMedia: [{
    event_id: event.id, source_url: event.image_url, user_id: targetUserId,
    image_key: `pending/${targetUserId}/${event.id}.webp`, source_sha256: 'a'.repeat(64),
    target_sha256: 'b'.repeat(64), byte_length: 1, source_review_status: 'manual_review',
    source_review_created_at: event.created_at,
  }] });
  if (!reviewPreflight.ok) return fail('LEGACY_EVENT_REVIEW_PRECHECK_FAILED');
  const source = parseEventImageUrl(event.image_url, { sourceOrigin, organizerId: event.organizer_id });
  if (!source) return fail('INVALID_LEGACY_EVENT_IMAGE_REFERENCE');
  let object;
  try { object = await readStableLegacyImage(readSourceObject, { ...source, userId: event.organizer_id }); }
  catch { return fail('LEGACY_EVENT_IMAGE_READ_FAILED'); }
  if (!object || Object.keys(object).length !== 2 || !Object.hasOwn(object, 'bytes') || !Object.hasOwn(object, 'contentType')
      || !Buffer.isBuffer(object.bytes) || object.bytes.length < 1 || object.bytes.length > MAX_SOURCE_BYTES
      || !MIME_TYPES.has(object.contentType)) return fail('INVALID_LEGACY_EVENT_IMAGE_OBJECT');
  const sourceSha256 = sha256(object.bytes);
  const idempotencyKey = createHmac('sha256', 'fam-ru-legacy-event-media-v1').update(event.id).digest('hex').slice(0, 32);
  let stored;
  try { stored = await mediaStore.put({ userId: targetUserId, bytes: object.bytes, contentType: object.contentType,
    maxBytes: MAX_SOURCE_BYTES, idempotencyKey, sourceSha256 }); }
  catch { return {...fail('LEGACY_EVENT_IMAGE_TRANSFER_FAILED'), staged_media_may_remain:true}; }
  if (!stored || typeof stored.key !== 'string' || !new RegExp(`^pending/${targetUserId}/${UUID.source.slice(1, -1)}\\.webp$`, 'i').test(stored.key)
      || stored.contentType !== 'image/webp' || !Number.isSafeInteger(stored.bytes) || stored.bytes < 1 || stored.bytes > MAX_TARGET_BYTES
      || !/^[a-f0-9]{64}$/.test(stored.sha256 ?? '') || stored.sourceSha256 !== sourceSha256) {
    // A deterministic key may already be in use by another migration attempt.
    // Never delete a staged object without an exclusive cleanup lease.
    return {...fail('INVALID_LEGACY_EVENT_IMAGE_TARGET'), staged_media_may_remain:true};
  }
  let targetBytes;
  if (stored.readbackVerified !== true) {
    try { targetBytes = await mediaStore.get(stored.key); } catch { targetBytes = null; }
    if (!Buffer.isBuffer(targetBytes) || targetBytes.length !== stored.bytes || sha256(targetBytes) !== stored.sha256) {
      return {...fail('LEGACY_EVENT_IMAGE_READBACK_MISMATCH'), staged_media_may_remain:true};
    }
  }
  return Object.freeze({ ok: true, code: 'LEGACY_EVENT_IMAGE_STAGED_FOR_REVIEW', media: Object.freeze({
    event_id: event.id, source_url: event.image_url, user_id: targetUserId, image_key: stored.key,
    source_sha256: sourceSha256, target_sha256: stored.sha256, byte_length: stored.bytes,
    source_review_status: 'manual_review', source_review_created_at: event.created_at,
  }), live_cutover_authorized: false });
}
