import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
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

import { mapLegacyNotificationReads } from './notification-read-migration.mjs';
import { createNotificationReadYdbImporter } from './notification-read-ydb-import.mjs';
import { importSyntheticRollbackScope, rollbackSyntheticScope, syntheticRollbackPlanDigest } from './synthetic-linked-rollback.mjs';
import { importSyntheticRollbackBatches, rollbackSyntheticBatches } from './synthetic-batched-rollback.mjs';
const notice = { user_id: reader, notification_key: 'synthetic-' + randomUUID(), read_at: stamp };
const noticePlan = mapLegacyNotificationReads([notice]);
const plans = [listingPlan, favoritePlan, messagePlan, noticePlan];
const expectedDigest = syntheticRollbackPlanDigest(plans);
const runId = 'synthetic-rollback-' + randomUUID();
const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT || 'grpc://127.0.0.1:2136/local';
if (!/^grpc:\/\/127\.0\.0\.1:\d{4,5}\/local$/.test(endpoint)) throw Error('loopback_required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
try {
  await driver.ready();
  const client = query(driver);
  const sql = (strings, ...values) => { const s = client(strings, ...values); s.on('error', () => {}); return s; };
  sql.begin = client.begin.bind(client);
  for (const id of [owner, reader]) await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${id},${id},${school},'student',true);`;
  // A pre-existing read marker must survive rollback.
  assert.equal((await createNotificationReadYdbImporter(sql).importBatch(noticePlan)).inserted, 1);
  const args = { sql, runId, plans, expectedDigest };
  assert.equal((await importSyntheticRollbackScope(args)).ok, true);
  assert.equal((await importSyntheticRollbackScope(args)).code, 'ROLLBACK_RUN_ALREADY_EXISTS');
  assert.equal((await rollbackSyntheticScope({ ...args, expectedDigest: 'a'.repeat(64) })).ok, false);
  await sql`UPDATE fam_messages SET body='Изменено' WHERE id=${messageId};`;
  assert.equal((await rollbackSyntheticScope(args)).code, 'ROLLBACK_TARGET_CHANGED');
  await sql`UPDATE fam_messages SET body=${message.body} WHERE id=${messageId};`;
  // Later moderation history and notification reads must survive rollback.
  const auditId = randomUUID();
  await sql`INSERT INTO fam_school_content_audit
    (event_id,school_id,actor_id,entity_id,entity_type,action,details,created_at)
    VALUES (${auditId},${school},${owner},${listingId},'listing','listing_reviewed','{}',CurrentUtcTimestamp());`;
  assert.equal((await rollbackSyntheticScope({ ...args, verifyOnly: true })).code, 'SYNTHETIC_SCOPE_VERIFIED');
  assert.equal((await rollbackSyntheticScope(args)).code, 'ROLLBACK_EXTERNAL_DEPENDENCY');
  await sql`DELETE FROM fam_school_content_audit WHERE event_id=${auditId};`;
  const externalNotice = 'message:' + messageId;
  await sql`INSERT INTO fam_notification_reads (user_id,notification_key,read_at)
    VALUES (${owner},${externalNotice},CurrentUtcTimestamp());`;
  assert.equal((await rollbackSyntheticScope(args)).code, 'ROLLBACK_EXTERNAL_DEPENDENCY');
  await sql`DELETE FROM fam_notification_reads WHERE user_id=${owner} AND notification_key=${externalNotice};`;
  // A new dependency outside the import must block deletion of the listing.
  await sql`INSERT INTO fam_favorites (user_id,listing_id,created_at) VALUES
    (${owner},${listingId},CurrentUtcTimestamp());`;
  assert.equal((await rollbackSyntheticScope(args)).code, 'ROLLBACK_EXTERNAL_DEPENDENCY');
  await sql`DELETE FROM fam_favorites WHERE user_id=${owner} AND listing_id=${listingId};`;
  assert.equal((await rollbackSyntheticScope({ ...args, beforeCommit: async () => { throw Error('synthetic interruption'); } })).ok, false);
  assert.equal((await sql`SELECT id FROM fam_messages WHERE id=${messageId};`)[0].length, 1);
  assert.equal((await rollbackSyntheticScope(args)).code, 'SYNTHETIC_SCOPE_ROLLED_BACK');
  assert.equal((await rollbackSyntheticScope(args)).code, 'SYNTHETIC_SCOPE_ALREADY_ROLLED_BACK');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId};`)[0].length, 0);
  assert.equal((await sql`SELECT id FROM fam_messages WHERE id=${messageId};`)[0].length, 0);
  assert.equal((await sql`SELECT user_id FROM fam_favorites WHERE user_id=${reader} AND listing_id=${listingId};`)[0].length, 0);
  assert.equal((await sql`SELECT user_id FROM fam_notification_reads WHERE user_id=${reader} AND notification_key=${notice.notification_key};`)[0].length, 1);
  // Two private objects are represented by registry metadata. One registry row
  // existed before import; the other is created by the importer.
  const secondId = randomUUID();
  const keys = [0, 1].map(() => `pending/${owner}/${randomUUID()}.webp`);
  const mediaListings = [listingId, secondId].map((id, i) => ({
    ...listingPlan.listings[0], id, status: 'hidden', photo_status: 'pending', image_key: keys[i],
  }));
  const mediaPlan = { ok: true, code: 'LISTING_MEDIA_MAPPING_READY', listings: mediaListings,
    listing_media: mediaListings.map(row => ({ listing_id: row.id, user_id: owner, image_key: row.image_key,
      source_sha256: 'a'.repeat(64), target_sha256: 'b'.repeat(64), byte_length: 120,
      source_review_status: 'approved', source_review_created_at: null })), live_import_authorized: false };
  await sql`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
    VALUES (${keys[0]},${owner},Unwrap(CAST(${stamp} AS Timestamp)),'pending','',Unwrap(CAST(${stamp} AS Timestamp)));`;
  const mediaPlans = [mediaPlan, favoritePlan, messagePlan, noticePlan];
  const mediaArgs = { sql, runId: 'synthetic-rollback-' + randomUUID(), plans: mediaPlans,
    expectedDigest: syntheticRollbackPlanDigest(mediaPlans) };
  assert.equal((await importSyntheticRollbackScope(mediaArgs)).code, 'SYNTHETIC_ROLLBACK_SCOPE_IMPORTED');
  await sql`UPDATE fam_pending_media SET claim_token='changed' WHERE object_key=${keys[0]};`;
  assert.equal((await rollbackSyntheticScope(mediaArgs)).code, 'ROLLBACK_MEDIA_CHANGED');
  await sql`UPDATE fam_pending_media SET claim_token='' WHERE object_key=${keys[0]};`;
  const mediaRollback = await rollbackSyntheticScope(mediaArgs);
  assert.equal(mediaRollback.code, 'SYNTHETIC_SCOPE_ROLLED_BACK');
  assert.deepEqual(mediaRollback.retained_unregistered_media_keys, [keys[1]]);
  const restored = (await sql`SELECT status,claim_token,created_at=CAST(${stamp} AS Timestamp) AS exact_created,
    claim_until=CAST(${stamp} AS Timestamp) AS exact_until FROM fam_pending_media WHERE object_key=${keys[0]};`)[0];
  assert.deepEqual(restored, [{ status: 'pending', claim_token: '', exact_created: true, exact_until: true }]);
  assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key=${keys[1]};`)[0].length, 0);
  // A larger scope is split in dependency order. A crash after a committed
  // child can resume, and a crash during reverse rollback can resume as well.
  const secondListing = { ...listingPlan.listings[0], id: randomUUID(), title: 'Второй учебник' };
  const batchPlans = [{ ...listingPlan, listings: [...listingPlan.listings, secondListing] }, favoritePlan, messagePlan, noticePlan];
  const batchArgs = { sql, runId: 'synthetic-rollback-batch-' + randomUUID(), plans: batchPlans,
    expectedDigest: syntheticRollbackPlanDigest(batchPlans), batchSize: 1 };
  let interrupted = false;
  const partial = await importSyntheticRollbackBatches({ ...batchArgs, async afterScope(index) {
    if (index === 0 && !interrupted) { interrupted = true; throw Error('synthetic interruption'); }
  } });
  assert.equal(partial.code, 'BATCH_IMPORT_INTERRUPTED');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId};`)[0].length, 1);
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${secondListing.id};`)[0].length, 0);
  await sql`UPDATE fam_synthetic_rollback_journal SET state='batch_importing_0' WHERE run_id=${batchArgs.runId};`;
  assert.equal((await rollbackSyntheticBatches(batchArgs)).code, 'BATCH_CHILD_JOURNAL_UNEXPECTED');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId};`)[0].length, 1);
  await sql`UPDATE fam_synthetic_rollback_journal SET state='batch_importing_1' WHERE run_id=${batchArgs.runId};`;
  assert.equal((await importSyntheticRollbackBatches({ ...batchArgs, expectedDigest: 'a'.repeat(64) })).code, 'INVALID_BATCH_SCOPE');
  assert.equal((await importSyntheticRollbackBatches(batchArgs)).code, 'SYNTHETIC_BATCHES_IMPORTED');
  assert.equal((await importSyntheticRollbackBatches(batchArgs)).code, 'SYNTHETIC_BATCHES_IMPORTED');
  const firstChild = 'synthetic-rollback-' + createHash('sha256')
    .update(JSON.stringify([batchArgs.runId, 4])).digest('hex');
  const savedChild = (await sql`SELECT plan_digest,ownership_json,ownership_digest,state
    FROM fam_synthetic_rollback_journal WHERE run_id=${firstChild};`)[0][0];
  assert.ok(savedChild);
  await sql`DELETE FROM fam_synthetic_rollback_journal WHERE run_id=${firstChild};`;
  assert.equal((await rollbackSyntheticBatches(batchArgs)).code, 'BATCH_CHILD_JOURNAL_MISSING');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId};`)[0].length, 1);
  await sql`INSERT INTO fam_synthetic_rollback_journal (run_id,plan_digest,ownership_json,ownership_digest,state)
    VALUES (${firstChild},${savedChild.plan_digest},${savedChild.ownership_json},${savedChild.ownership_digest},${savedChild.state});`;
  // Continue the existing interrupted-rollback checks after explicit fixture repair.
  await sql`UPDATE fam_messages SET body='Изменено' WHERE id=${messageId};`;
  assert.equal((await rollbackSyntheticBatches(batchArgs)).code, 'ROLLBACK_TARGET_CHANGED');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId};`)[0].length, 1);
  await sql`UPDATE fam_messages SET body=${message.body} WHERE id=${messageId};`;
  let rollbackInterrupted = false;
  assert.equal((await rollbackSyntheticBatches({ ...batchArgs, async afterScope() {
    if (!rollbackInterrupted) { rollbackInterrupted = true; throw Error('synthetic rollback interruption'); }
  } })).code, 'BATCH_ROLLBACK_INTERRUPTED');
  assert.equal((await rollbackSyntheticBatches(batchArgs)).code, 'SYNTHETIC_BATCHES_ROLLED_BACK');
  assert.equal((await rollbackSyntheticBatches(batchArgs)).code, 'SYNTHETIC_BATCHES_ALREADY_ROLLED_BACK');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId} OR id=${secondListing.id};`)[0].length, 0);
  assert.equal((await sql`SELECT id FROM fam_messages WHERE id=${messageId};`)[0].length, 0);
  assert.equal((await sql`SELECT user_id FROM fam_notification_reads WHERE user_id=${reader} AND notification_key=${notice.notification_key};`)[0].length, 1);
  // Exceed the single-scope limit to exercise multiple committed transactions.
  const largeListings = Array.from({ length: 101 }, () => ({ ...listingPlan.listings[0], id: randomUUID() }));
  const largePlans = [{ ...listingPlan, listings: largeListings }, { ...favoritePlan, rows: [] },
    { ...messagePlan, rows: [] }, { ...noticePlan, rows: [] }];
  const largeArgs = { sql, runId: 'synthetic-rollback-batch-' + randomUUID(), plans: largePlans,
    expectedDigest: syntheticRollbackPlanDigest(largePlans), batchSize: 50 };
  const largeImport = await importSyntheticRollbackBatches(largeArgs);
  assert.equal(largeImport.code, 'SYNTHETIC_BATCHES_IMPORTED', JSON.stringify(largeImport));
  assert.equal(largeImport.chunks, 3);
  assert.equal((await sql`SELECT id FROM fam_listings WHERE school_id=${school} LIMIT 200;`)[0].length, 101);
  const largeRollback = await rollbackSyntheticBatches(largeArgs);
  assert.equal(largeRollback.code, 'SYNTHETIC_BATCHES_ROLLED_BACK', JSON.stringify(largeRollback));
  assert.equal((await sql`SELECT id FROM fam_listings WHERE school_id=${school} LIMIT 200;`)[0].length, 0);
  console.log('SYNTHETIC_BATCH_ROLLBACK_PASS: interruption, resume, conflict and pre-existing row preserved');
  console.log('SYNTHETIC_LINKED_ROLLBACK_PASS');
} finally { await driver.close(); }
