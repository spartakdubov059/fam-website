import { createHash } from 'node:crypto';
import { mapLegacyListings, mapLegacyListingsWithMedia } from './listing-migration.mjs';

const SOURCE_COLUMNS = Object.freeze([
  'id', 'user_id', 'title', 'category', 'description', 'price_text', 'status', 'created_at',
  'image_url', 'city', 'school_id', 'is_event', 'max_seats', 'event_date', 'event_time', 'event_type',
  'moderation_status', 'photo_status',
]);
const IMAGE_QUEUE_COLUMNS = Object.freeze(['queue_id','listing_id', 'user_id', 'image_path', 'status', 'created_at']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const digest = (label, rows) => createHash('sha256')
  .update(JSON.stringify([label, rows]))
  .digest('hex');

const LISTINGS_SQL = `SELECT id, user_id, title, category, description, price_text, status,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  image_url, city, school_id, is_event, max_seats, event_date::text AS event_date, event_time::text AS event_time, event_type,
  moderation_status, photo_status
  FROM public.listings
  WHERE ($1::uuid IS NULL OR id > $1::uuid)
  ORDER BY id ASC
  LIMIT $2`;

const IMAGE_QUEUE_SQL = `SELECT id AS queue_id, listing_id, user_id, image_path, status,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
  FROM private.listing_image_moderation_queue
  WHERE ($1::uuid IS NULL OR id > $1::uuid)
  ORDER BY id ASC
  LIMIT $2`;

const exactFields = (row, fields) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === fields.length && fields.every(field => Object.hasOwn(row, field));
const sourceError = code => Object.assign(new Error(code), { sourceCode: code });
const validSnapshot = snapshot => exactFields(snapshot,
  ['ok', 'listings', 'imageQueue', 'listingsDigest', 'imageQueueDigest', 'snapshotDigest'])
  && snapshot.ok === true && Array.isArray(snapshot.listings) && Array.isArray(snapshot.imageQueue)
  && [snapshot.listingsDigest, snapshot.imageQueueDigest, snapshot.snapshotDigest]
    .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  && snapshot.listingsDigest===digest('fam-ru-public-listings-v1',snapshot.listings)
  && snapshot.imageQueueDigest===digest('fam-ru-private-listing-image-queue-v1',snapshot.imageQueue)
  && snapshot.snapshotDigest===digest('fam-ru-listing-source-snapshot-v1',[snapshot.listings,snapshot.imageQueue]);

async function readPages(query, { sql, fields, pageSize, maxRows, afterOf, paramsForPage, readFailureCode }) {
  const rows = [];
  let after = null;
  for (;;) {
    let result;
    try { result = await query(sql, paramsForPage(after, pageSize)); }
    catch { throw sourceError(readFailureCode); }
    if (!result || !Array.isArray(result.rows) || result.rows.length > pageSize) {
      throw sourceError('LISTING_SOURCE_PAGE_INVALID');
    }
    if (rows.length + result.rows.length > maxRows) throw sourceError('LISTING_SOURCE_TOO_LARGE');
    if (!result.rows.length) break;
    for (const row of result.rows) {
      if (!exactFields(row, fields) || typeof afterOf(row) !== 'string'
          || (rows.length && afterOf(row) <= afterOf(rows.at(-1)))) throw sourceError('LISTING_SOURCE_PAGINATION_INVALID');
      rows.push(row);
    }
    after = afterOf(rows.at(-1));
    if (result.rows.length < pageSize) break;
  }
  return rows;
}

// Uses one PostgreSQL REPEATABLE READ, READ ONLY transaction per snapshot for
// both public listings and their private image-review rows. The caller supplies
// a standard pg-compatible pool with read-only credentials.
export function createPostgresListingSnapshotReader(pool) {
  if (typeof pool?.connect !== 'function') throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({
    async readSnapshot({ pageSize = 100, maxRows = 10000 } = {}) {
      if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
          || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10000) {
        return fail('INVALID_LISTING_EXPORT_CONFIG');
      }
      let client;
      let inTransaction = false;
      try {
        client = await pool.connect();
        if (typeof client?.query !== 'function' || typeof client?.release !== 'function') {
          return fail('LISTING_SOURCE_READ_FAILED');
        }
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        inTransaction = true;
        const listings = await readPages(client.query.bind(client), {
          sql: LISTINGS_SQL, fields: SOURCE_COLUMNS, pageSize, maxRows,
          afterOf: row => row.id,
          paramsForPage: (after, limit) => [after, limit],
          readFailureCode: 'LISTING_SOURCE_READ_FAILED',
        });
        const ids = listings.map(row => row.id);
        if (ids.some(id => !UUID.test(id)) || new Set(ids).size !== ids.length) throw sourceError('LISTING_IDS_INVALID');
        // Read the entire queue, including orphaned rows. Filtering by known
        // listings would silently hide broken source relationships.
        const queueRows = await readPages(client.query.bind(client), {
          sql: IMAGE_QUEUE_SQL, fields: IMAGE_QUEUE_COLUMNS, pageSize, maxRows,
          afterOf: row => row.queue_id,
          paramsForPage: (after, limit) => [after, limit],
          readFailureCode: 'LISTING_IMAGE_QUEUE_READ_FAILED',
        });
        const imageQueue=queueRows.map(({queue_id,...row})=>row);
        if(queueRows.some(row=>!UUID.test(row.queue_id)))throw sourceError('LISTING_IMAGE_QUEUE_ID_INVALID');
        const listingIds=new Set(ids);
        if (imageQueue.some(row => !listingIds.has(row.listing_id))) throw sourceError('LISTING_IMAGE_QUEUE_SCOPE_INVALID');
        if(new Set(imageQueue.map(row=>row.listing_id)).size!==imageQueue.length)
          throw sourceError('LISTING_IMAGE_QUEUE_AMBIGUOUS');
        await client.query('COMMIT');
        inTransaction = false;
        return Object.freeze({
          ok: true,
          listings: Object.freeze(listings),
          imageQueue: Object.freeze(imageQueue),
          listingsDigest: digest('fam-ru-public-listings-v1', listings),
          imageQueueDigest: digest('fam-ru-private-listing-image-queue-v1', imageQueue),
          snapshotDigest: digest('fam-ru-listing-source-snapshot-v1', [listings, imageQueue]),
        });
      } catch (error) {
        if (inTransaction) try { await client.query('ROLLBACK'); } catch { /* release still runs */ }
        return fail(error?.sourceCode ?? 'LISTING_SOURCE_READ_FAILED');
      } finally {
        try { client?.release?.(); } catch { /* pooled client is still discarded by its owner */ }
      }
    },
  });
}

// Reads two complete, transactionally consistent snapshots and refuses drift.
// Optional mediaStore may stage private objects. No YDB, auth, or cutover access.
export async function exportPublicListings({ snapshotReader, profiles, pageSize = 100, maxRows = 10000,
  sourceOrigin, readSourceObject, mediaStore, maxMediaBytes } = {}) {
  if (typeof snapshotReader?.readSnapshot !== 'function' || !Array.isArray(profiles)
      || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
      || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10000) {
    return fail('INVALID_LISTING_EXPORT_CONFIG');
  }
  let first, second;
  try {
    first = await snapshotReader.readSnapshot({ pageSize, maxRows });
    if (!first?.ok) return fail(first?.code ?? 'LISTING_SOURCE_READ_FAILED');
    second = await snapshotReader.readSnapshot({ pageSize, maxRows });
    if (!second?.ok) return fail(second?.code ?? 'LISTING_SOURCE_READ_FAILED');
  } catch {
    return fail('LISTING_SOURCE_READ_FAILED');
  }
  if (!validSnapshot(first) || !validSnapshot(second)) return fail('INVALID_LISTING_SOURCE_SNAPSHOT');
  if (first.snapshotDigest !== second.snapshotDigest
      || first.listings.length !== second.listings.length
      || first.imageQueue.length !== second.imageQueue.length) {
    return fail('LISTING_SOURCE_CHANGED_DURING_EXPORT');
  }
  const mediaPresent = second.imageQueue.length > 0 || second.listings.some(row =>
    (typeof row.image_url === 'string' && row.image_url !== '') || row.photo_status !== 'none');
  if (mediaPresent && (typeof sourceOrigin !== 'string' || typeof readSourceObject !== 'function'
      || typeof mediaStore?.put !== 'function' || typeof mediaStore?.get !== 'function'
      || typeof mediaStore?.delete !== 'function')) {
    return fail('LISTING_MEDIA_RECONCILIATION_REQUIRED');
  }
  const mapping = mediaPresent
    ? await mapLegacyListingsWithMedia(second.listings, { profiles, sourceOrigin, readSourceObject, mediaStore,
      imageReviewQueue: second.imageQueue, maxTotalBytes: maxMediaBytes })
    : mapLegacyListings(second.listings, { profiles });
  if (!mapping.ok) return Object.freeze({ ...mapping, live_import_authorized: false });
  const profileSnapshotDigest = digest('fam-ru-listing-owner-school-map-v1',
    [...profiles].map(({ user_id, school_id }) => [user_id, school_id]).sort(([a], [b]) => a.localeCompare(b)));
  return Object.freeze({
    ok: true,
    code: 'LISTING_SOURCE_EXPORTED',
    source_table: 'public.listings',
    source_tables: Object.freeze(['public.listings','private.listing_image_moderation_queue']),
    row_count: second.listings.length,
    source_digest: second.listingsDigest,
    image_queue_digest: second.imageQueueDigest,
    snapshot_digest: second.snapshotDigest,
    owner_school_snapshot_digest: profileSnapshotDigest,
    mapping,
    live_import_authorized: false,
  });
}
