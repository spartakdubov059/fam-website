import { createHash } from 'node:crypto';
import { LEGACY_EVENT_SOURCE_FIELDS, legacyEventSourceSnapshotDigest, mapLegacyEvents } from './legacy-event-migration.mjs';

const FIELDS = LEGACY_EVENT_SOURCE_FIELDS;
const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const SQL = `SELECT id,school_id,organizer_id,title,description,image_url,city,participants_needed,status,
  CASE WHEN event_date IS NULL THEN NULL ELSE to_char(event_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS event_date,
  CASE WHEN created_at IS NULL THEN NULL ELSE to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS created_at
  FROM public.events WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const sourceError = code => Object.assign(new Error(code), { sourceCode: code });

function validRawRow(row) {
  return exact(row, FIELDS) && UUID.test(row.id) && UUID.test(row.school_id) && UUID.test(row.organizer_id)
    && [row.title, row.description, row.image_url, row.city, row.status].every(value => value === null || typeof value === 'string')
    && (row.participants_needed === null || Number.isSafeInteger(row.participants_needed))
    && [row.event_date, row.created_at].every(value => value === null || (typeof value === 'string' && ISO_TIMESTAMP.test(value)));
}

function validSnapshot(snapshot) {
  return exact(snapshot, ['ok', 'rows', 'sourceDigest', 'snapshotDigest']) && snapshot.ok === true
    && Array.isArray(snapshot.rows) && snapshot.rows.length <= 10_000 && snapshot.rows.every(validRawRow)
    && [snapshot.sourceDigest, snapshot.snapshotDigest].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
    && snapshot.sourceDigest === legacyEventSourceSnapshotDigest(snapshot.rows)
    && snapshot.snapshotDigest === digest(['fam-ru-public-events-snapshot-v1', snapshot.rows]);
}

async function readPages(query, { pageSize, maxRows }) {
  const rows = [];
  let after = null;
  for (;;) {
    let result;
    try { result = await query(SQL, [after, pageSize]); }
    catch { throw sourceError('LEGACY_EVENT_SOURCE_READ_FAILED'); }
    if (!result || !Array.isArray(result.rows) || result.rows.length > pageSize)
      throw sourceError('LEGACY_EVENT_SOURCE_PAGE_INVALID');
    if (rows.length + result.rows.length > maxRows) throw sourceError('LEGACY_EVENT_SOURCE_TOO_LARGE');
    if (!result.rows.length) break;
    for (const row of result.rows) {
      if (!validRawRow(row) || (after !== null && row.id <= after)
          || (rows.length && row.id <= rows.at(-1).id)) throw sourceError('LEGACY_EVENT_SOURCE_PAGINATION_INVALID');
      rows.push(Object.freeze({ ...row }));
    }
    after = rows.at(-1).id;
    if (result.rows.length < pageSize) break;
  }
  return rows;
}

/** Read-only, bounded PostgreSQL snapshot reader. It never writes to the source. */
export function createPostgresLegacyEventSnapshotReader(pool) {
  if (typeof pool?.connect !== 'function') throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({ async readSnapshot({ pageSize = 100, maxRows = 10_000 } = {}) {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
        || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10_000)
      return fail('INVALID_LEGACY_EVENT_EXPORT_CONFIG');
    let client, inTransaction = false;
    try {
      client = await pool.connect();
      if (typeof client?.query !== 'function' || typeof client?.release !== 'function')
        return fail('LEGACY_EVENT_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); inTransaction = true;
      const rows = await readPages(client.query.bind(client), { pageSize, maxRows });
      await client.query('COMMIT'); inTransaction = false;
      return Object.freeze({ ok: true, rows: Object.freeze(rows),
        sourceDigest: legacyEventSourceSnapshotDigest(rows),
        snapshotDigest: digest(['fam-ru-public-events-snapshot-v1', rows]) });
    } catch (error) {
      if (inTransaction) try { await client.query('ROLLBACK'); } catch { /* release still runs */ }
      return fail(error?.sourceCode ?? 'LEGACY_EVENT_SOURCE_READ_FAILED');
    } finally { try { client?.release?.(); } catch { /* connection owner handles discard */ } }
  } });
}

/** Double-reads a bounded snapshot and maps only stable snapshots with per-row decisions. */
export async function exportLegacyEvents({ snapshotReader, decisions, existingListingIds, eventMedia = [],
  pageSize = 100, maxRows = 10_000 } = {}) {
  if (typeof snapshotReader?.readSnapshot !== 'function' || !Array.isArray(decisions)
      || !(existingListingIds instanceof Set) || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500
      || !Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 10_000)
    return fail('INVALID_LEGACY_EVENT_EXPORT_CONFIG');
  let first, second;
  try {
    first = await snapshotReader.readSnapshot({ pageSize, maxRows });
    if (!first?.ok) return fail(first?.code ?? 'LEGACY_EVENT_SOURCE_READ_FAILED');
    second = await snapshotReader.readSnapshot({ pageSize, maxRows });
    if (!second?.ok) return fail(second?.code ?? 'LEGACY_EVENT_SOURCE_READ_FAILED');
  } catch { return fail('LEGACY_EVENT_SOURCE_READ_FAILED'); }
  if (!validSnapshot(first) || !validSnapshot(second)) return fail('INVALID_LEGACY_EVENT_SOURCE_SNAPSHOT');
  if (first.snapshotDigest !== second.snapshotDigest || first.rows.length !== second.rows.length)
    return fail('LEGACY_EVENT_SOURCE_CHANGED_DURING_EXPORT');
  const mapping = mapLegacyEvents(second.rows, decisions, { existingListingIds, eventMedia });
  if (!mapping.ok) return Object.freeze({ ...mapping, live_import_authorized: false });
  return Object.freeze({ ok: true, code: 'LEGACY_EVENT_SOURCE_EXPORTED', source_table: 'public.events',
    row_count: second.rows.length, source_digest: second.sourceDigest, snapshot_digest: second.snapshotDigest,
    source_rows: second.rows, mapping, live_import_authorized: false });
}
