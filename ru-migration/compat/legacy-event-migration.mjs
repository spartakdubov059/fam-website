import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SOURCE_FIELDS = Object.freeze(['id', 'school_id', 'organizer_id', 'title', 'description', 'image_url', 'city',
  'participants_needed', 'status', 'event_date', 'created_at']);
const DECISION_FIELDS = Object.freeze(['source_digest', 'target_school_id', 'target_user_id', 'event_type',
  'max_seats', 'participants_needed_resolution', 'source_status_resolution', 'target_price_text', 'target_status', 'event_date', 'event_time', 'image_disposition',
  'duplicate_listing_id', 'reviewed_by']);
const EVENT_TYPES = new Set(['open', 'request', 'limited']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = (code, row_index) => ({ ok: false, code, ...(row_index === undefined ? {} : { row_index }),
  live_import_authorized: false });
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const timestamp = value => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value)) || !day(match[1]) || Number(match[2]) > 23
      || Number(match[3]) > 59 || Number(match[4]) > 59) return false;
  if (match[6] !== 'Z' && (Number(match[6].slice(1, 3)) > 23 || Number(match[6].slice(4, 6)) > 59)) return false;
  return true;
};
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const time = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value);

/**
 * Prepares only explicitly reviewed synthetic/source snapshots of legacy events.
 * It reads no database, writes no files and never makes an event visible.
 * Decisions are bound to a digest of the complete source row and must come from an
 * authorized, separately verified review process; this mapper does not verify that authority.
 */
export function mapLegacyEvents(sourceRows, decisions, { existingListingIds, eventMedia = [] } = {}) {
  if (!Array.isArray(sourceRows) || sourceRows.length > 10_000 || !Array.isArray(decisions)
      || !(existingListingIds instanceof Set) || !Array.isArray(eventMedia) || eventMedia.length > sourceRows.length
      || sourceRows.length !== decisions.length) return fail('INVALID_LEGACY_EVENT_INPUT');
  const mediaByEvent = new Map();
  for (const media of eventMedia) {
    if (!exact(media, ['event_id', 'source_url', 'user_id', 'image_key', 'source_sha256', 'target_sha256', 'byte_length', 'source_review_status', 'source_review_created_at'])
        || !UUID.test(media.event_id) || !UUID.test(media.user_id)
        || typeof media.source_url !== 'string' || media.source_url.length > 2048
        || typeof media.image_key !== 'string' || !new RegExp(`^pending/${media.user_id}/${UUID.source.slice(1, -1)}\\.webp$`, 'i').test(media.image_key)
        || !/^[a-f0-9]{64}$/.test(media.source_sha256) || !/^[a-f0-9]{64}$/.test(media.target_sha256)
        || !Number.isSafeInteger(media.byte_length) || media.byte_length < 1 || media.byte_length > 2 * 1024 * 1024
        || media.source_review_status !== 'manual_review'
        || (media.source_review_created_at !== null && typeof media.source_review_created_at !== 'string')
        || mediaByEvent.has(media.event_id)) return fail('INVALID_LEGACY_EVENT_MEDIA');
    mediaByEvent.set(media.event_id, media);
  }
  const seenIds = new Set();
  const seenDecisionIds = new Set();
  const mapped = [];

  for (let index = 0; index < sourceRows.length; index++) {
    const source = sourceRows[index];
    const decision = decisions[index];
    if (!exact(source, SOURCE_FIELDS) || !UUID.test(source.id) || !UUID.test(source.school_id)
        || !UUID.test(source.organizer_id) || typeof source.title !== 'string' || source.title.trim().length < 1
        || source.title.length > 80 || typeof source.description !== 'string' || source.description.length > 1000
        || (source.image_url !== null && (typeof source.image_url !== 'string' || source.image_url.length > 2048))
        || (source.city !== null && (typeof source.city !== 'string' || source.city.length > 120))
        || (source.participants_needed !== null && (!Number.isSafeInteger(source.participants_needed) || source.participants_needed < 0))
        || typeof source.status !== 'string' || source.status.length > 64
        || (source.event_date !== null && !timestamp(source.event_date)) || !timestamp(source.created_at)) return fail('INVALID_LEGACY_EVENT_ROW', index);
    if (seenIds.has(source.id) || existingListingIds.has(source.id)) return fail('LEGACY_EVENT_ID_CONFLICT', index);
    seenIds.add(source.id);

    const digest = legacyEventRowDigest(source);
    if (!exact(decision, DECISION_FIELDS) || decision.source_digest !== digest) return fail('EVENT_REVIEW_DECISION_MISSING_OR_STALE', index);
    if (seenDecisionIds.has(decision.source_digest)) return fail('DUPLICATE_EVENT_REVIEW_DECISION', index);
    seenDecisionIds.add(decision.source_digest);
    const media = mediaByEvent.get(source.id);
    if (typeof decision.target_school_id !== 'string' || !decision.target_school_id.trim() || decision.target_school_id.length > 200
        || !UUID.test(decision.target_user_id)
        || typeof decision.reviewed_by !== 'string' || !UUID.test(decision.reviewed_by)) return fail('EVENT_IDENTITY_OR_SCHOOL_REVIEW_REQUIRED', index);
    // The operator must explicitly attest that this exact status is safe to import
    // as a new hidden record; merely recognizing its string is not enough.
    const expectedStatusResolution = ['active', 'pending', 'hidden'].includes(source.status)
      ? `${source.status}_candidate_import_hidden` : null;
    if (!expectedStatusResolution || decision.source_status_resolution !== expectedStatusResolution)
      return fail('EVENT_SOURCE_STATUS_SEMANTICS_UNVERIFIED', index);
    const expectedCapacityResolution = source.participants_needed === null ? 'not_provided'
      : 'confirmed_max_seats';
    if (decision.participants_needed_resolution !== expectedCapacityResolution
        || (source.participants_needed !== null && decision.max_seats !== source.participants_needed))
      return fail('EVENT_CAPACITY_SOURCE_RECONCILIATION_REQUIRED', index);
    if (source.participants_needed === null && (decision.event_type === 'limited' || decision.max_seats !== 0))
      return fail('EVENT_CAPACITY_SOURCE_RECONCILIATION_REQUIRED', index);
    if (!EVENT_TYPES.has(decision.event_type) || !Number.isSafeInteger(decision.max_seats)
        || decision.max_seats < 0 || decision.max_seats > 500
        || (decision.event_type === 'limited' ? decision.max_seats < 1 : decision.max_seats !== 0)) return fail('EVENT_CAPACITY_REVIEW_REQUIRED', index);
    if (decision.target_status !== 'hidden') return fail('EVENT_MUST_REMAIN_HIDDEN', index);
    if (typeof decision.target_price_text !== 'string' || decision.target_price_text.length > 50)
      return fail('EVENT_PRICE_TEXT_REVIEW_REQUIRED', index);
    if (decision.event_date !== null && !day(decision.event_date)) return fail('EVENT_DATE_REVIEW_REQUIRED', index);
    if (decision.event_time !== null && !time(decision.event_time)) return fail('EVENT_LOCAL_TIME_REVIEW_REQUIRED', index);
    if (source.event_date === null && decision.event_date !== null) return fail('EVENT_DATE_DECISION_MISMATCH', index);
    if (source.event_date !== null && decision.event_date === null) return fail('EVENT_DATE_ARCHIVE_ONLY_REQUIRES_SEPARATE_ROUTE', index);
    if (decision.event_date !== null && source.event_date === null) return fail('EVENT_DATE_DECISION_MISMATCH', index);
    if (decision.image_disposition !== 'no_image_confirmed' && decision.image_disposition !== 'private_media_verified')
      return fail('EVENT_IMAGE_REVIEW_REQUIRED', index);
    if (source.image_url) {
      if (decision.image_disposition !== 'private_media_verified' || !media || media.source_url !== source.image_url
          || media.user_id !== decision.target_user_id) return fail('EVENT_MEDIA_IMPORT_REQUIRES_LISTING_MEDIA_BINDING', index);
    } else if (decision.image_disposition !== 'no_image_confirmed' || media) return fail('EVENT_IMAGE_DECISION_MISMATCH', index);
    if (decision.duplicate_listing_id !== null) {
      if (!UUID.test(decision.duplicate_listing_id)) return fail('EVENT_DUPLICATE_REVIEW_REQUIRED', index);
      if (!existingListingIds.has(decision.duplicate_listing_id)) return fail('EVENT_DUPLICATE_REVIEW_TARGET_MISSING', index);
      return fail('EVENT_ALREADY_REPRESENTED_BY_LISTING', index);
    }

    mapped.push(Object.freeze({ id: source.id, user_id: decision.target_user_id, school_id: decision.target_school_id,
      title: source.title, description: source.description, category: 'Мероприятия', price_text: decision.target_price_text,
      event_date: decision.event_date ?? '', event_time: decision.event_time ?? '', event_type: decision.event_type,
      max_seats: decision.max_seats, image_key: media?.image_key ?? '', photo_status: media ? 'pending' : 'none', city: source.city,
      status: 'hidden', created_at: source.created_at, source_digest: digest,
      source_snapshot: Object.freeze({ ...source }), review_snapshot: Object.freeze({ ...decision }),
      review_digest: sha256(JSON.stringify(decision)), media_snapshot: media ? Object.freeze({ ...media }) : null,
      media_digest: sha256(JSON.stringify(media ?? null)) }));
  }
  if (mediaByEvent.size !== mapped.filter(event => event.media_snapshot !== null).length)
    return fail('LEGACY_EVENT_MEDIA_ORPHANED');
  mapped.sort((a, b) => a.id.localeCompare(b.id));
  const inventory = mapped.map(({ id, source_digest, review_digest, media_digest }) => ({ id, source_digest, review_digest, media_digest }));
  const inventoryDigest = sha256(JSON.stringify(inventory));
  return Object.freeze({ ok: true, code: 'LEGACY_EVENT_REVIEW_MAPPING_READY', events: Object.freeze(mapped),
    inventory_sha256: inventoryDigest, live_import_authorized: false });
}

/** Projects the reviewed event plan into the existing transactional listing importer contract. */
export function toLegacyEventListingImportPlan(reviewPlan) {
  if (!exact(reviewPlan, ['ok', 'code', 'events', 'inventory_sha256', 'live_import_authorized'])
      || reviewPlan.ok !== true || reviewPlan.code !== 'LEGACY_EVENT_REVIEW_MAPPING_READY'
      || reviewPlan.live_import_authorized !== false || !Array.isArray(reviewPlan.events)
      || !/^[a-f0-9]{64}$/.test(reviewPlan.inventory_sha256)) return fail('INVALID_LEGACY_EVENT_REVIEW_PLAN');
  const listings = [];
  const listingMedia = [];
  const inventory = [];
  for (const event of reviewPlan.events) {
    if (!exact(event, ['id', 'user_id', 'school_id', 'title', 'description', 'category', 'price_text', 'event_date',
      'event_time', 'event_type', 'max_seats', 'image_key', 'photo_status', 'city', 'status', 'created_at',
      'source_digest', 'source_snapshot', 'review_snapshot', 'review_digest', 'media_snapshot', 'media_digest'])
        || event.status !== 'hidden' || event.category !== 'Мероприятия'
        || !/^[a-f0-9]{64}$/.test(event.source_digest) || !/^[a-f0-9]{64}$/.test(event.review_digest)
        || !exact(event.source_snapshot, SOURCE_FIELDS) || legacyEventRowDigest(event.source_snapshot) !== event.source_digest
        || !exact(event.review_snapshot, DECISION_FIELDS) || sha256(JSON.stringify(event.review_snapshot)) !== event.review_digest
        || sha256(JSON.stringify(event.media_snapshot)) !== event.media_digest
        || event.id !== event.source_snapshot.id || event.title !== event.source_snapshot.title
        || event.description !== event.source_snapshot.description || event.city !== event.source_snapshot.city
        || event.created_at !== event.source_snapshot.created_at || event.user_id !== event.review_snapshot.target_user_id
        || event.school_id !== event.review_snapshot.target_school_id || event.price_text !== event.review_snapshot.target_price_text
        || event.max_seats !== event.review_snapshot.max_seats || event.event_type !== event.review_snapshot.event_type
        || event.review_snapshot.participants_needed_resolution !== (event.source_snapshot.participants_needed === null ? 'not_provided' : 'confirmed_max_seats')
        || event.review_snapshot.source_status_resolution !== `${event.source_snapshot.status}_candidate_import_hidden`
        || event.event_date !== (event.review_snapshot.event_date ?? '')
        || event.event_time !== (event.review_snapshot.event_time ?? '')
        || event.review_snapshot.source_digest !== event.source_digest || event.review_snapshot.target_status !== 'hidden'
        || !['active', 'pending', 'hidden'].includes(event.source_snapshot.status)
        || !['no_image_confirmed', 'private_media_verified'].includes(event.review_snapshot.image_disposition)
        || !UUID.test(event.review_snapshot.reviewed_by))
      return fail('LEGACY_EVENT_PLAN_NOT_IMPORTABLE');
    const hasImage = typeof event.source_snapshot.image_url === 'string' && event.source_snapshot.image_url.length > 0;
    if (hasImage !== (event.review_snapshot.image_disposition === 'private_media_verified')) return fail('LEGACY_EVENT_PLAN_NOT_IMPORTABLE');
    if (hasImage) {
      const media = event.media_snapshot;
      if (!exact(media, ['event_id', 'source_url', 'user_id', 'image_key', 'source_sha256', 'target_sha256', 'byte_length', 'source_review_status', 'source_review_created_at'])
          || media.event_id !== event.id || media.source_url !== event.source_snapshot.image_url || media.user_id !== event.user_id
          || media.image_key !== event.image_key || event.photo_status !== 'pending' || media.source_review_status !== 'manual_review'
          || (media.source_review_created_at !== null && typeof media.source_review_created_at !== 'string'))
        return fail('LEGACY_EVENT_PLAN_NOT_IMPORTABLE');
      listingMedia.push(Object.freeze({ listing_id: event.id, user_id: event.user_id, image_key: media.image_key,
        source_sha256: media.source_sha256, target_sha256: media.target_sha256, byte_length: media.byte_length,
        source_review_status: media.source_review_status, source_review_created_at: media.source_review_created_at }));
    } else if (event.image_key !== '' || event.photo_status !== 'none' || event.media_snapshot !== null)
      return fail('LEGACY_EVENT_PLAN_NOT_IMPORTABLE');
    inventory.push({ id: event.id, source_digest: event.source_digest, review_digest: event.review_digest, media_digest: event.media_digest });
    listings.push(Object.freeze({ id: event.id, user_id: event.user_id, school_id: event.school_id,
      title: event.title, description: event.description, category: event.category, price_text: event.price_text,
      status: 'hidden', city: event.city, created_at: event.created_at, is_event: true,
      event_date: event.event_date, event_time: event.event_time, event_type: event.event_type,
      max_seats: event.max_seats, image_key: event.image_key, photo_status: event.photo_status }));
  }
  if (sha256(JSON.stringify(inventory)) !== reviewPlan.inventory_sha256) return fail('LEGACY_EVENT_INVENTORY_DIGEST_MISMATCH');
  return Object.freeze({ ok: true, code: listingMedia.length ? 'LISTING_MEDIA_MAPPING_READY' : 'LISTING_MAPPING_READY',
    listings: Object.freeze(listings), ...(listingMedia.length ? { listing_media: Object.freeze(listingMedia) } : {}), live_import_authorized: false });
}

export const LEGACY_EVENT_SOURCE_FIELDS = Object.freeze([...SOURCE_FIELDS]);

export function legacyEventRowDigest(row) {
  if (!exact(row, SOURCE_FIELDS)) return null;
  try { return sha256(JSON.stringify(row)); } catch { return null; }
}

/** Hashes only an already projected source page; it does not fetch or persist data. */
export function legacyEventSourceSnapshotDigest(rows) {
  if (!Array.isArray(rows) || rows.length > 10_000 || rows.some(row => legacyEventRowDigest(row) === null)) return null;
  try { return sha256(JSON.stringify(['fam-ru-legacy-events-snapshot-v1', rows])); } catch { return null; }
}
