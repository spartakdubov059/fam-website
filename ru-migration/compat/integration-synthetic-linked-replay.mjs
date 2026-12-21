import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { mapLegacyListings } from './listing-migration.mjs';
import { mapLegacyFavorites } from './favorite-migration.mjs';
import { mapLegacyMessages, legacyMessageReviewDigest } from './message-migration.mjs';
import { createListingYdbImporter } from './listing-ydb-import.mjs';
import { createFavoriteYdbImporter } from './favorite-ydb-import.mjs';
import { createMessageYdbImporter } from './message-ydb-import.mjs';

// Disposable loopback YDB only. Exercise real mappers and writers together.
const issuer = `https://synthetic-linked-${randomUUID()}.invalid`;
const school = `synthetic-linked-${randomUUID()}`;
const owner = randomUUID(), reader = randomUUID(), listingId = randomUUID(), favoriteId = randomUUID(), messageId = randomUUID();
const stamp = '2026-11-30T12:34:56.123456Z';
const profiles = [{ user_id: owner, school_id: school }, { user_id: reader, school_id: school }];
const listing = { id: listingId, user_id: owner, title: 'Учебник', category: 'Учёба', description: 'Синтетическое объявление',
  price_text: 'Бесплатно', status: 'active', created_at: stamp, image_url: null, city: null, school_id: school,
  is_event: false, max_seats: 0, event_date: null, event_time: null, event_type: null, moderation_status: 'approved', photo_status: 'none' };
const favorite = { id: favoriteId, user_id: reader, listing_id: listingId, created_at: stamp };
const message = { id: messageId, sender_id: reader, receiver_id: owner, listing_id: listingId,
  body: 'Синтетический вопрос об учебнике', is_read: false, created_at: stamp };
const listingPlan = mapLegacyListings([listing], { profiles });
const favoritePlan = mapLegacyFavorites([favorite], { profiles: profiles.map(({ user_id }) => ({ user_id })), listings: [{ listing_id: listingId }] });
const messagePlan = mapLegacyMessages([message], { profiles, listings: [{ listing_id: listingId, owner_id: owner, school_id: school }],
  reviewManifest: [{ source_id: messageId, source_sha256: legacyMessageReviewDigest(message), decision: 'approved' }] });
for (const plan of [listingPlan, favoritePlan, messagePlan]) assert.equal(plan.ok, true, JSON.stringify(plan));
const driver = new Driver('grpc://127.0.0.1:2136/local');
let sql, connected = false;
try {
  await driver.ready(); connected = true;
  const client = query(driver);
  sql = (strings, ...values) => { const statement = client(strings, ...values); statement.on('error', () => {}); return statement; };
  sql.begin = client.begin.bind(client);
  for (const id of [owner, reader]) await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${id},${id},${school},'student',true);`;
  const listings = createListingYdbImporter(sql), favorites = createFavoriteYdbImporter(sql), messages = createMessageYdbImporter(sql);
  assert.equal((await favorites.importBatch(favoritePlan)).code, 'FAVORITE_TARGET_LISTING_MISSING_OR_AMBIGUOUS');
  const firstListing = await listings.importBatch(listingPlan);
  assert.equal(firstListing.inserted, 1, JSON.stringify(firstListing));
  // Simulate process interruption after the first committed table. New client
  // reconstructs plans from the same source, and verifies the committed row.
  const resumedDriver = new Driver('grpc://127.0.0.1:2136/local');
  try {
    await resumedDriver.ready();
    const resumed = query(resumedDriver);
    assert.equal((await createListingYdbImporter(resumed).importBatch(listingPlan)).unchanged, 1);
    assert.equal((await createFavoriteYdbImporter(resumed).importBatch(favoritePlan)).inserted, 1);
    assert.equal((await createMessageYdbImporter(resumed).importBatch(messagePlan)).inserted, 1);
    for (const [factory, plan] of [[createListingYdbImporter, listingPlan], [createFavoriteYdbImporter, favoritePlan], [createMessageYdbImporter, messagePlan]]) {
      const replay = await factory(resumed).importBatch(plan);
      assert.equal(replay.ok, true, JSON.stringify(replay)); assert.equal(replay.unchanged, 1);
    }
    const listingRows = (await resumed`SELECT id, created_at = CAST(${stamp} AS Timestamp) AS exact_time FROM fam_listings WHERE id=${listingId};`)[0];
    const favoriteRows = (await resumed`SELECT legacy_source_id, created_at = CAST(${stamp} AS Timestamp) AS exact_time FROM fam_favorites WHERE user_id=${reader} AND listing_id=${listingId};`)[0];
    const messageRows = (await resumed`SELECT sender_id,receiver_id,listing_id,created_at = CAST(${stamp} AS Timestamp) AS exact_time FROM fam_messages WHERE id=${messageId};`)[0];
    assert.equal(listingRows.length, 1); assert.equal(listingRows[0].exact_time, true);
    assert.equal(favoriteRows.length, 1); assert.equal(favoriteRows[0].legacy_source_id, favoriteId); assert.equal(favoriteRows[0].exact_time, true);
    assert.equal(messageRows.length, 1); assert.deepEqual(messageRows[0], { sender_id: reader, receiver_id: owner, listing_id: listingId, exact_time: true });
  } finally { await resumedDriver.close(); }
  console.log('YDB_LINKED_REPLAY_PASS: actual listing/favorite/message writers, dependency refusal, interruption, replay and microsecond timestamps');
} finally {
  try {
    if (connected) await sql.begin(async tx => {
      await tx`DELETE FROM fam_messages WHERE id=${messageId};`;
      await tx`DELETE FROM fam_favorites WHERE user_id=${reader} AND listing_id=${listingId};`;
      await tx`DELETE FROM fam_listings WHERE id=${listingId};`;
      await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
    });
  } finally { await driver.close(); }
}
