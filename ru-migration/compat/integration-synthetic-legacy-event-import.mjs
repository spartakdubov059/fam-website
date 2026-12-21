import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createListingYdbImporter, toYdbListingTimestamp } from './listing-ydb-import.mjs';
import { encodeLegacyEventSnapshot, decodeLegacyEventSnapshot } from './legacy-event-backup-envelope.mjs';
import { legacyEventRowDigest, legacyEventSourceSnapshotDigest, mapLegacyEvents, toLegacyEventListingImportPlan } from './legacy-event-migration.mjs';

const eventId = randomUUID(), sourceSchoolId = randomUUID(), schoolId = `synthetic-school-${randomUUID()}`;
const sourceOrganizerId = randomUUID(), organizerId = randomUUID(), reviewerId = randomUUID();
const issuer = `https://synthetic-event-${randomUUID()}.invalid`, subject = randomUUID();
const event = { id: eventId, school_id: sourceSchoolId, organizer_id: sourceOrganizerId, title: 'Synthetic imported event',
  description: 'Synthetic event migration rehearsal', image_url: null, city: 'Синтетический город',
  participants_needed: 12, status: 'pending', event_date: '2026-12-10T12:15:00.123456+03:00',
  created_at: '2026-11-30T09:00:00.654321Z' };
const sourceSnapshot = { rows: [event], source_digest: legacyEventSourceSnapshotDigest([event]) };
const syntheticArchiveKey = randomBytes(32);
const archive = encodeLegacyEventSnapshot(sourceSnapshot, syntheticArchiveKey);
assert.equal(archive.ok, true, JSON.stringify(archive));
const restored = decodeLegacyEventSnapshot(archive.bytes, archive.sha256, syntheticArchiveKey);
assert.equal(restored.ok, true, JSON.stringify(restored));
assert.deepEqual(restored.rows, [event]);

const decision = { source_digest: legacyEventRowDigest(restored.rows[0]), target_school_id: schoolId,
  target_user_id: organizerId, event_type: 'limited', max_seats: 12, participants_needed_resolution: 'confirmed_max_seats',
  source_status_resolution: 'pending_candidate_import_hidden', target_price_text: '', target_status: 'hidden',
  event_date: '2026-12-10', event_time: '12:15', image_disposition: 'no_image_confirmed',
  duplicate_listing_id: null, reviewed_by: reviewerId };
const mapped = mapLegacyEvents(restored.rows, [decision], { existingListingIds: new Set() });
assert.equal(mapped.ok, true, JSON.stringify(mapped));
const listingPlan = toLegacyEventListingImportPlan(mapped);
assert.equal(listingPlan.ok, true, JSON.stringify(listingPlan));
assert.equal(listingPlan.live_import_authorized, false);

const driver = new Driver('grpc://127.0.0.1:2136/local');
let sql, connected = false;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
  sql.begin = client.begin.bind(client);
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${subject},${organizerId},${schoolId},'student',true);`;
  const importer = createListingYdbImporter(sql);
  assert.deepEqual(await importer.importBatch(listingPlan),
    { ok: true, code: 'LISTING_BATCH_IMPORTED', inserted: 1, unchanged: 0, media_linked: 0, live_import_authorized: false });
  assert.deepEqual(await importer.importBatch(listingPlan),
    { ok: true, code: 'LISTING_BATCH_IMPORTED', inserted: 0, unchanged: 1, media_linked: 0, live_import_authorized: false });
  const rows = (await sql`SELECT id,user_id,school_id,title,description,city,is_event,event_date,event_time,event_type,
      max_seats,status,created_at = CAST(${toYdbListingTimestamp(event.created_at)} AS Timestamp) AS exact_created
      FROM fam_listings WHERE id=${eventId} LIMIT 2;`)[0];
  assert.equal(rows.length, 1);
  assert.deepEqual({ id: rows[0].id, user_id: rows[0].user_id, school_id: rows[0].school_id,
    title: rows[0].title, description: rows[0].description, city: rows[0].city, is_event: rows[0].is_event,
    event_date: rows[0].event_date, event_time: rows[0].event_time, event_type: rows[0].event_type,
    max_seats: Number(rows[0].max_seats), status: rows[0].status, created_at_exact: rows[0].exact_created },
    { id: eventId, user_id: organizerId, school_id: schoolId, title: event.title, description: event.description,
      city: event.city, is_event: true, event_date: '2026-12-10', event_time: '12:15', event_type: 'limited',
      max_seats: 12, status: 'hidden', created_at_exact: true });
  assert.equal(restored.source_digest, sourceSnapshot.source_digest);
  assert.match(createHash('sha256').update(archive.bytes).digest('hex'), /^[a-f0-9]{64}$/);
  console.log('YDB_SYNTHETIC_LEGACY_EVENT_IMPORT_PASS: archived source snapshot, reviewed hidden listing, stable source ID, city, exact retry');
} finally {
  if (connected) {
    try { await sql.begin(async tx => {
      await tx`DELETE FROM fam_listings WHERE id=${eventId};`;
      await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${subject};`;
    }); } finally { await driver.close(); }
  } else await driver.close();
}
