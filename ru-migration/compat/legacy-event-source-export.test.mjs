import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyEventRowDigest } from './legacy-event-migration.mjs';
import { createPostgresLegacyEventSnapshotReader, exportLegacyEvents } from './legacy-event-source-export.mjs';

const school = '11111111-1111-4111-8111-111111111111';
const organizer = '22222222-2222-4222-8222-222222222222';
const reviewer = '33333333-3333-4333-8333-333333333333';
const eventA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const eventB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const row = (id, overrides = {}) => ({ id, school_id: school, organizer_id: organizer, title: 'Synthetic event',
  description: 'Synthetic event description', image_url: null, city: 'Синтетический город',
  participants_needed: 5, status: 'pending', event_date: '2026-12-10T09:00:00.123456Z',
  created_at: '2026-11-30T09:00:00.654321Z', ...overrides });
const decision = source => ({ source_digest: legacyEventRowDigest(source), target_school_id: 'synthetic-school',
  target_user_id: '44444444-4444-4444-8444-444444444444', event_type: 'limited', max_seats: 5,
  participants_needed_resolution: 'confirmed_max_seats', source_status_resolution: 'pending_candidate_import_hidden',
  target_price_text: '', target_status: 'hidden', event_date: '2026-12-10', event_time: '09:00',
  image_disposition: 'no_image_confirmed', duplicate_listing_id: null, reviewed_by: reviewer });

function makeSource(rows, { mutateOnSecond = false, failRead = false, duplicatePage = false } = {}) {
  let transactionCount = 0, currentRows;
  const log = [], queries = [];
  const pool = { log, queries, async connect() {
    return { async query(sql, params = []) {
      log.push(sql);
      if (sql.startsWith('BEGIN TRANSACTION')) {
        transactionCount++;
        currentRows = structuredClone(rows);
        if (mutateOnSecond && transactionCount === 2) currentRows[0].title = 'changed during export';
        return { rows: [] };
      }
      if (sql === 'COMMIT' || sql === 'ROLLBACK') { currentRows = null; return { rows: [] }; }
      queries.push({ sql, params });
      if (failRead) throw new Error('synthetic source read failure');
      assert.ok(currentRows);
      const [after, limit] = params;
      if (duplicatePage && after !== null) return { rows: [currentRows[0]] };
      return { rows: currentRows.filter(item => after === null || item.id > after)
        .sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit) };
    }, release() { log.push('RELEASE'); } };
  } };
  pool.reader = createPostgresLegacyEventSnapshotReader(pool);
  return pool;
}

test('reads public.events in a bounded read-only transaction with stable UUID pagination and microseconds', async () => {
  const pool = makeSource([row(eventB), row(eventA)]);
  const snapshot = await pool.reader.readSnapshot({ pageSize: 1, maxRows: 10 });
  assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
  assert.deepEqual(snapshot.rows.map(item => item.id), [eventA, eventB]);
  assert.equal(snapshot.rows[0].event_date, '2026-12-10T09:00:00.123456Z');
  assert.equal(snapshot.rows[0].created_at, '2026-11-30T09:00:00.654321Z');
  assert.equal(pool.queries.length, 3, 'two full pages and one terminal empty page');
  assert.deepEqual(pool.queries.map(item => item.params), [[null, 1], [eventA, 1], [eventB, 1]]);
  assert.match(pool.queries[0].sql, /FROM public\.events WHERE \(\$1::uuid IS NULL OR id > \$1::uuid\)/);
  assert.ok(pool.log[0].endsWith('READ ONLY'));
  assert.deepEqual(pool.log.slice(-2), ['COMMIT', 'RELEASE']);
});

test('double-snapshot export maps only stable rows and never grants live import', async () => {
  const sourceRows = [row(eventA)];
  const source = makeSource(sourceRows);
  const exported = await exportLegacyEvents({ snapshotReader: source.reader, decisions: sourceRows.map(decision),
    existingListingIds: new Set(), pageSize: 1, maxRows: 10 });
  assert.equal(exported.ok, true, JSON.stringify(exported));
  assert.equal(exported.source_table, 'public.events');
  assert.equal(exported.row_count, 1);
  assert.equal(exported.mapping.events[0].status, 'hidden');
  assert.deepEqual(exported.source_rows, sourceRows);
  assert.equal(exported.live_import_authorized, false);
});

test('refuses source drift, failed reads, bad paging, and source rows lacking migration-required values', async () => {
  assert.equal((await exportLegacyEvents({ snapshotReader: makeSource([row(eventA)], { mutateOnSecond: true }).reader,
    decisions: [decision(row(eventA))], existingListingIds: new Set() })).code, 'LEGACY_EVENT_SOURCE_CHANGED_DURING_EXPORT');
  const failed = makeSource([row(eventA)], { failRead: true });
  assert.equal((await exportLegacyEvents({ snapshotReader: failed.reader, decisions: [decision(row(eventA))],
    existingListingIds: new Set() })).code, 'LEGACY_EVENT_SOURCE_READ_FAILED');
  assert.deepEqual(failed.log.slice(-2), ['ROLLBACK', 'RELEASE']);
  const duplicate = makeSource([row(eventA)], { duplicatePage: true });
  assert.equal((await duplicate.reader.readSnapshot({ pageSize: 1 })).code, 'LEGACY_EVENT_SOURCE_PAGINATION_INVALID');
  const nullable = row(eventA, { title: null });
  const nullableExport = await exportLegacyEvents({ snapshotReader: makeSource([nullable]).reader,
    decisions: [decision(nullable)], existingListingIds: new Set() });
  assert.equal(nullableExport.code, 'INVALID_LEGACY_EVENT_ROW');
  assert.equal((await makeSource([row(eventA)]).reader.readSnapshot({ pageSize: 0 })).code,
    'INVALID_LEGACY_EVENT_EXPORT_CONFIG');
});
