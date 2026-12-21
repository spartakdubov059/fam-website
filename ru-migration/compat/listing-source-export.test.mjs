import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPostgresListingSnapshotReader, exportPublicListings } from './listing-source-export.mjs';

const owner = '12345678-1234-4234-8234-123456789abc';
const school = 'school-synthetic-a';
const profileRows = [{ user_id: owner, school_id: school }];
const row = (id, overrides = {}) => ({
  id, user_id: owner, title: 'Синтетическое объявление', category: 'Вещи', description: 'Тестовое описание',
  price_text: 'Бесплатно', status: 'active', created_at: '2026-12-01T10:00:00Z', image_url: null,
  city: null, school_id: school, is_event: false, max_seats: 0, event_date: null, event_time: null,
  event_type: null, moderation_status: 'approved', photo_status: 'none', ...overrides,
});

function source(rows, { mutateOnSecondRead = false, failOnRead = false, queueRows = [],
  mutateQueueOnSecondRead = false, failQueueRead = false, mutateQueueAfterListingRead = false } = {}) {
  let transactions = 0;
  let inTransaction = null;
  let listingsReadInTransaction = false;
  const requests = [];
  const queueRequests = [];
  const log = [];
  const pool = {
    requests,
    queueRequests,
    baseQueueRows: queueRows,
    async connect() {
      const client = {
        async query(sql, params = []) {
          log.push(sql);
          if (sql.startsWith('BEGIN TRANSACTION')) {
            transactions++;
            inTransaction = { listings: structuredClone(rows), queue: structuredClone(queueRows) };
            if (mutateOnSecondRead && transactions > 1 && inTransaction.listings.length)
              inTransaction.listings[0].title = 'Изменено между снимками';
            if (mutateQueueOnSecondRead && transactions > 1 && inTransaction.queue.length)
              inTransaction.queue[0].status = 'approved';
            listingsReadInTransaction = false;
            return { rows: [] };
          }
          if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            inTransaction = null;
            return { rows: [] };
          }
          assert.ok(inTransaction, 'both source tables must be read in one transaction');
          if (sql.includes('FROM public.listings')) {
            requests.push({ sql, params });
            if (failOnRead) throw new Error('synthetic source read failure');
            listingsReadInTransaction = true;
            const [after, limit] = params;
            const data = inTransaction.listings.filter(item => after === null || item.id > after)
              .sort((a, b) => a.id.localeCompare(b.id)).slice(0, limit);
            if (mutateQueueAfterListingRead && data.length) queueRows[0] && (queueRows[0].status = 'approved');
            return { rows: data };
          }
          if (sql.includes('FROM private.listing_image_moderation_queue')) {
            assert.equal(listingsReadInTransaction, true);
            queueRequests.push({ sql, params });
            if (failQueueRead) throw new Error('synthetic private queue read failure');
            const [after, limit] = params;
            const data = inTransaction.queue.map(item=>({queue_id:item.queue_id??item.listing_id,...item}))
              .filter(item => after === null || item.queue_id > after)
              .sort((a, b) => a.queue_id.localeCompare(b.queue_id)).slice(0, limit);
            return { rows: data };
          }
          throw new Error('unexpected SQL in synthetic source');
        },
        release() { log.push('RELEASE'); },
      };
      return client;
    },
  };
  pool.snapshotReader = createPostgresListingSnapshotReader(pool);
  pool.log = log;
  return pool;
}

test('exports bounded, stable listing snapshots and maps all rows without live-import authority', async () => {
  const first = row('12345678-1234-4234-8234-123456789001');
  const second = row('12345678-1234-4234-8234-123456789002', { title: 'Другое синтетическое объявление' });
  const client = source([first, second]);
  const result = await exportPublicListings({ snapshotReader: client.snapshotReader, profiles: profileRows, pageSize: 1, maxRows: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.source_table, 'public.listings');
  assert.equal(result.row_count, 2);
  assert.match(result.source_digest, /^[a-f0-9]{64}$/);
  assert.match(result.owner_school_snapshot_digest, /^[a-f0-9]{64}$/);
  assert.match(result.image_queue_digest, /^[a-f0-9]{64}$/);
  assert.equal(result.live_import_authorized, false);
  assert.equal(result.mapping.live_import_authorized, false);
  assert.deepEqual(result.mapping.listings.map(item => item.id), [first.id, second.id]);
  assert.equal(client.requests.length, 6, 'two consistent snapshots each use two listing pages plus one terminating page');
  assert.ok(client.requests.every(request => request.sql.includes('FROM public.listings')));
  assert.ok(client.log.filter(item => item.startsWith('BEGIN TRANSACTION')).length === 2);
  assert.equal(client.queueRequests.length, 2, 'empty queue is checked in each consistent snapshot');
});

test('refuses a source that changes between the two export passes', async () => {
  const client = source([row('12345678-1234-4234-8234-123456789001')], { mutateOnSecondRead: true });
  assert.equal((await exportPublicListings({ snapshotReader: client.snapshotReader, profiles: profileRows })).code, 'LISTING_SOURCE_CHANGED_DURING_EXPORT');
});

test('rejects changed listing rows when the reader keeps stale digests', async () => {
  const original=source([row('12345678-1234-4234-8234-123456789001')]).snapshotReader;
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,listings:snapshot.listings.map(listing=>({...listing,title:'Подменённое объявление'}))};
  }};
  assert.equal((await exportPublicListings({snapshotReader,profiles:profileRows})).code,
    'INVALID_LISTING_SOURCE_SNAPSHOT');
});

test('refuses a private image queue that changes between bounded snapshots', async () => {
  const id = '12345678-1234-4234-8234-123456789001';
  const queue = { listing_id: id, user_id: owner, image_path: `${owner}/listing_${owner}_pending-2026.webp`,
    status: 'processing', created_at: '2026-12-01T10:00:00Z' };
  const client = source([row(id)], { queueRows: [queue], mutateQueueOnSecondRead: true });
  assert.equal((await exportPublicListings({ snapshotReader: client.snapshotReader, profiles: profileRows })).code,
    'LISTING_SOURCE_CHANGED_DURING_EXPORT');
});

test('PostgreSQL snapshot reads public listings and private queue in one read-only repeatable-read transaction', async () => {
  const calls = [];
  const rowValue = { listing_id: '12345678-1234-4234-8234-123456789001', user_id: owner,
    image_path: `${owner}/listing_${owner}_pending-2026.webp`, status: 'processing',
    created_at: '2026-12-01T10:00:00Z' };
  const item = rowValue.listing_id;
  const listings = [row(item)];
  const pool = {
    async connect() {
      let snapshot;
      return {
        async query(sql, params = []) {
          calls.push({ sql, params });
          if (sql.startsWith('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')) {
            snapshot = { listings, queue: [rowValue] }; return { rows: [] };
          }
          if (sql.includes('FROM public.listings')) return { rows: snapshot.listings.slice(0, params[1]) };
          if (sql.includes('FROM private.listing_image_moderation_queue')) return { rows: snapshot.queue.slice(0, params[1])
            .map(row=>({queue_id:row.listing_id,...row})) };
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const result = await createPostgresListingSnapshotReader(pool).readSnapshot({ pageSize: 25, maxRows: 100 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.imageQueue, [rowValue]);
  assert.equal(calls[0].sql, 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.match(calls.find(call => call.sql.includes('FROM public.listings')).sql, /FROM public\.listings/);
  const queueQuery = calls.find(call => call.sql.includes('FROM private.listing_image_moderation_queue'));
  assert.match(queueQuery.sql, /^SELECT id AS queue_id, listing_id, user_id, image_path, status,/);
  assert.doesNotMatch(queueQuery.sql, /attempts|next_attempt_at|locked_until|last_reason/i);
  assert.deepEqual(queueQuery.params, [null, 25]);
  assert.equal(calls.at(-1).sql, 'COMMIT');
});

test('one PostgreSQL snapshot cannot mix listing metadata from before a queue change with queue state after it', async () => {
  const id = '12345678-1234-4234-8234-123456789001';
  const queue = { listing_id: id, user_id: owner, image_path: `${owner}/listing_${owner}_pending-2026.webp`,
    status: 'processing', created_at: '2026-12-01T10:00:00Z' };
  const pool = source([row(id)], { queueRows: [queue], mutateQueueAfterListingRead: true });
  const snapshot = await pool.snapshotReader.readSnapshot();
  assert.equal(snapshot.ok, true);
  assert.equal(pool.baseQueueRows[0].status, 'approved', 'fixture changed after the listing SELECT');
  assert.equal(snapshot.imageQueue[0].status, 'processing', 'the open repeatable-read snapshot keeps the queue row from BEGIN');
  const statements = pool.log.filter(value => value.startsWith('BEGIN') || value.includes('FROM public.listings')
    || value.includes('FROM private.listing_image_moderation_queue') || value === 'COMMIT');
  assert.equal(statements.length, 4);
  assert.equal(statements[0], 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.ok(statements[1].includes('FROM public.listings'));
  assert.ok(statements[2].includes('FROM private.listing_image_moderation_queue'));
  assert.equal(statements[3], 'COMMIT');
});

test('fails closed on source errors, oversize pages, and malformed rows', async () => {
  const sourceFailure = source([], { failOnRead: true });
  assert.equal((await exportPublicListings({ snapshotReader: sourceFailure.snapshotReader, profiles: profileRows })).code,
    'LISTING_SOURCE_READ_FAILED');
  assert.deepEqual(sourceFailure.log.slice(-2), ['ROLLBACK', 'RELEASE'], 'listing query failure rolls back and releases the connection');
  const oneRow = source([row('12345678-1234-4234-8234-123456789001')]);
  assert.equal((await exportPublicListings({ snapshotReader: oneRow.snapshotReader, profiles: profileRows, maxRows: 1 })).ok, true);
  const tooLarge = source([
    row('12345678-1234-4234-8234-123456789001'), row('12345678-1234-4234-8234-123456789002'),
  ]);
  assert.equal((await exportPublicListings({ snapshotReader: tooLarge.snapshotReader, profiles: profileRows, maxRows: 1 })).code,
    'LISTING_SOURCE_TOO_LARGE');
  const malformed = row('12345678-1234-4234-8234-123456789001'); delete malformed.image_url;
  const malformedSource = source([malformed]);
  assert.equal((await exportPublicListings({ snapshotReader: malformedSource.snapshotReader, profiles: profileRows })).code,
    'LISTING_SOURCE_PAGINATION_INVALID');
  const queueFailure = source([row('12345678-1234-4234-8234-123456789001')], { failQueueRead: true });
  assert.equal((await exportPublicListings({ snapshotReader: queueFailure.snapshotReader, profiles: profileRows })).code,
    'LISTING_IMAGE_QUEUE_READ_FAILED');
  assert.deepEqual(queueFailure.log.slice(-2), ['ROLLBACK', 'RELEASE'], 'private queue failure rolls back and releases the connection');
});

test('does not silently omit listings whose private photos still need reconciliation', async () => {
  const withPhoto = row('12345678-1234-4234-8234-123456789001', {
    image_url: 'https://storage.invalid/public/listings-images/photo.webp', photo_status: 'approved',
  });
  const client = source([withPhoto]);
  assert.equal((await exportPublicListings({ snapshotReader: client.snapshotReader, profiles: profileRows })).code,
    'LISTING_MEDIA_RECONCILIATION_REQUIRED');
});

test('exports approved listing photos through private staging and keeps them hidden for fresh review', async () => {
  const image = Buffer.from('synthetic listing photo');
  const sourceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const targetKey = `pending/${owner}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const objects = new Map();
  const mediaStore = {
    async put({ userId, bytes, sourceSha256 }) {
      assert.equal(userId, owner);
      objects.set(targetKey, Buffer.from(bytes));
      return { key: targetKey, contentType: 'image/webp', bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'), sourceSha256, created: true };
    },
    async get(key) { return Buffer.from(objects.get(key)); },
    async delete(key) { objects.delete(key); },
  };
  const photo = row('12345678-1234-4234-8234-123456789001', {
    image_url: `https://storage.synthetic.invalid/storage/v1/object/public/listings-images/listing_${owner}_${sourceId}.png`,
    photo_status: 'approved',
  });
  const result = await exportPublicListings({
    snapshotReader: source([photo]).snapshotReader, profiles: profileRows, sourceOrigin: 'https://storage.synthetic.invalid', mediaStore,
    readSourceObject: async ({ bucket, key, userId }) => {
      assert.deepEqual({ bucket, key, userId }, { bucket: 'listings-images', key: `listing_${owner}_${sourceId}.png`, userId: owner });
      return { bytes: image, contentType: 'image/png' };
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.live_import_authorized, false);
  assert.equal(result.mapping.listings[0].image_key, targetKey);
  assert.equal(result.mapping.listings[0].status, 'hidden');
  assert.equal(result.mapping.listings[0].photo_status, 'pending');
  assert.equal(result.mapping.listing_media[0].source_sha256, createHash('sha256').update(image).digest('hex'));
  assert.equal(objects.size, 1);
});

test('reconciles an unapproved private photo queue only as a fresh pending review', async () => {
  const image = Buffer.from('synthetic pending photo');
  const queue = { listing_id: '12345678-1234-4234-8234-123456789001', user_id: owner,
    image_path: `${owner}/listing_${owner}_pending-2026.webp`, status: 'processing',
    created_at: '2026-12-01T10:00:00Z' };
  const targetKey = `pending/${owner}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.webp`;
  const objects = new Map();
  const mediaStore = {
    async put({ bytes, sourceSha256 }) {
      objects.set(targetKey, Buffer.from(bytes));
      return { key: targetKey, contentType: 'image/webp', bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'), sourceSha256, created: true };
    },
    async get(key) { return Buffer.from(objects.get(key)); },
    async delete(key) { objects.delete(key); },
  };
  const pending = row(queue.listing_id, { status: 'hidden', image_url: null, photo_status: 'pending' });
  const result = await exportPublicListings({
    snapshotReader: source([pending], { queueRows: [queue] }).snapshotReader, profiles: profileRows, sourceOrigin: 'https://storage.synthetic.invalid',
    mediaStore,
    readSourceObject: async ({ bucket, key, userId }) => {
      assert.deepEqual({ bucket, key, userId }, { bucket: 'listing-images-pending', key: queue.image_path, userId: owner });
      return { bytes: image, contentType: 'image/jpeg' };
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mapping.listings[0].status, 'hidden');
  assert.equal(result.mapping.listings[0].photo_status, 'pending');
  assert.equal(result.mapping.listing_media[0].source_review_status, 'processing');
  assert.equal(result.mapping.listing_media[0].source_review_created_at, queue.created_at);
  assert.equal(objects.size, 1);
});

test('removes earlier staged photos if a later photo transfer fails', async () => {
  const image = Buffer.from('synthetic listing photo');
  const targetKey = `pending/${owner}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp`;
  const objects = new Map();
  const mediaStore = {
    async put({ bytes, sourceSha256 }) {
      objects.set(targetKey, Buffer.from(bytes));
      return { key: targetKey, contentType: 'image/webp', bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'), sourceSha256, created: true };
    },
    async get(key) { return Buffer.from(objects.get(key)); },
    async delete(key) { objects.delete(key); },
  };
  const photo = id => row(id, {
    image_url: `https://storage.synthetic.invalid/storage/v1/object/public/listings-images/listing_${owner}_${id}.png`,
    photo_status: 'approved',
  });
  const result = await exportPublicListings({
    snapshotReader: source([photo('12345678-1234-4234-8234-123456789001'), photo('12345678-1234-4234-8234-123456789002')]).snapshotReader,
    profiles: profileRows, sourceOrigin: 'https://storage.synthetic.invalid', mediaStore,
    readSourceObject: async ({ key }) => {
      if (key.endsWith('12345678-1234-4234-8234-123456789002.png')) throw new Error('synthetic interrupted photo read');
      return { bytes: image, contentType: 'image/png' };
    },
  });
  assert.equal(result.code, 'LISTING_MEDIA_TRANSFER_FAILED');
  assert.equal(result.live_import_authorized, false);
  assert.equal(result.orphaned_object_count, 0);
  assert.equal(objects.size, 0, 'failed batch must remove any object it created earlier in the batch');
});

test('rejects invalid limits and missing owner profile evidence', async () => {
  const client = source([row('12345678-1234-4234-8234-123456789001')]);
  assert.equal((await exportPublicListings({ snapshotReader: client.snapshotReader, profiles: profileRows, pageSize: 0 })).code,
    'INVALID_LISTING_EXPORT_CONFIG');
  const another = row('12345678-1234-4234-8234-123456789001', { user_id: '22345678-1234-4234-8234-123456789abc' });
  const otherSource = source([another]);
  assert.equal((await exportPublicListings({ snapshotReader: otherSource.snapshotReader, profiles: profileRows })).code,
    'LISTING_OWNER_MISMATCH');
});

test('rejects orphan image queue rows even when no listings exist',async()=>{
  const orphan={listing_id:'12345678-1234-4234-8234-123456789099',user_id:owner,
    image_path:'synthetic.webp',status:'queued',created_at:'2026-12-01T10:00:00Z'};
  const fixture=source([],{queueRows:[orphan]});
  const result=await fixture.snapshotReader.readSnapshot();
  assert.equal(result.code,'LISTING_IMAGE_QUEUE_SCOPE_INVALID');
  assert.equal(result.ok,false);
});

test('detects multiple queue records for one listing across page boundaries',async()=>{
  const listing='12345678-1234-4234-8234-123456789001';
  const base={listing_id:listing,user_id:owner,image_path:'synthetic.webp',status:'queued',created_at:'2026-12-01T10:00:00Z'};
  const fixture=source([row(listing)],{queueRows:[
    {...base,queue_id:'12345678-1234-4234-8234-123456789011'},
    {...base,queue_id:'12345678-1234-4234-8234-123456789012'},
  ]});
  assert.equal((await fixture.snapshotReader.readSnapshot({pageSize:1})).code,'LISTING_IMAGE_QUEUE_AMBIGUOUS');
});
