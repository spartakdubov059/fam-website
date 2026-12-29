import { isSyntheticReplayEndpoint } from './synthetic-loopback-endpoint.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { createMessageYdbImporter } from './message-ydb-import.mjs';
import { mapLegacyMessages, legacyMessageReviewDigest } from './message-migration.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_MESSAGE_THREAD !== '1' || !isSyntheticReplayEndpoint(endpoint))
  throw Error('Disposable loopback YDB required');
if (endpoint.includes(':2243/')) {
  const identity = process.env.FAM_RU_STAGING_RUN_ID;
  if (!/^[a-f0-9]{32}$/.test(identity || '')
      || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== identity)
    throw Error('Local staging identity required');
}
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const sender = randomUUID(), recipient = randomUUID(), stranger = randomUUID(), listing = randomUUID();
const school = 'synthetic-message-thread', rollback = Error('synthetic fixture rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      for (const id of [sender, recipient, stranger]) {
        await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
          VALUES ('synthetic-thread',${id},${id},${school},'student',true);`;
      }
      await tx`INSERT INTO fam_listings
        (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
        VALUES (${listing},${recipient},${school},'Тест','Синтетическое объявление','Учёба','Бесплатно',false,'','','',0,'','none','pending',CurrentUtcTimestamp());`;
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      const message = { sender_id: sender, receiver_id: recipient, school_id: school, listing_id: listing, body: 'Тест' };
      const unavailable = { ok: false, code: 'recipient_unavailable' };
      assert.deepEqual(await repo.createMessage(message), unavailable);
      await tx`UPDATE fam_listings SET status='active' WHERE id=${listing};`;
      assert.ok((await repo.createMessage(message)).id);
      await tx`DELETE FROM fam_listings WHERE id=${listing};`;
      assert.ok((await repo.createMessage({ ...message, sender_id: recipient, receiver_id: sender })).id);
      assert.deepEqual(await repo.createMessage({ ...message, sender_id: stranger }), unavailable);
      const historicalListing=randomUUID(), historicalId=randomUUID();
      const source={id:historicalId,sender_id:sender,receiver_id:recipient,listing_id:historicalListing,
        body:'Синтетическая история',is_read:true,created_at:'2026-11-20T10:00:00.123456Z'};
      const digest=legacyMessageReviewDigest(source);
      const mapped=mapLegacyMessages([source],{profiles:[sender,recipient].map(user_id=>({user_id,school_id:school})),
        listings:[],reviewManifest:[{source_id:historicalId,source_sha256:digest,decision:'approved'}],
        orphanListingReviews:[{source_id:historicalId,source_sha256:digest,listing_id:historicalListing,
          school_id:school,decision:'retain_historical_reference'}]});
      assert.equal(mapped.ok,true);
      const importer=createMessageYdbImporter(Object.assign((...args)=>tx(...args),{begin:callback=>callback(tx)}));
      assert.equal((await importer.importBatch(mapped)).inserted,1);
      assert.equal((await importer.importBatch(mapped)).unchanged,1);
      const stored=await tx`SELECT listing_id FROM fam_messages WHERE id=${historicalId};`;
      assert.equal(stored[0][0].listing_id,historicalListing);

      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error.cause !== rollback) throw error; }
  const remaining = await sql`SELECT id FROM fam_listings WHERE id=${listing};`;
  assert.equal(remaining[0].length, 0);
  console.log('SYNTHETIC_MESSAGE_THREAD_PASS: withdrawn listing, existing participants, rollback');
} finally { await driver.close(); }
