import { isSyntheticReplayEndpoint } from './synthetic-loopback-endpoint.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_OWN_LISTING_STATUS !== '1' || !isSyntheticReplayEndpoint(endpoint))
  throw Error('Disposable loopback YDB required');
if (endpoint.includes(':2243/')) {
  const identity = process.env.FAM_RU_STAGING_RUN_ID;
  if (!/^[a-f0-9]{32}$/.test(identity || '')
      || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== identity)
    throw Error('Local staging identity required');
}
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const id = randomUUID(), owner = randomUUID(), school = 'synthetic-own-status';
const rollback = Error('synthetic fixture rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      await tx`INSERT INTO fam_listings
        (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
        VALUES (${id},${owner},${school},'Тест','Синтетическое объявление','Учёба','Бесплатно',false,'','','',0,'','none','pending',CurrentUtcTimestamp());`;
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      assert.equal(await repo.ownListingExists(owner, id, school), true);
      assert.equal(await repo.ownListingExists(randomUUID(), id, school), false);
      assert.equal(await repo.ownListingExists(owner, id, 'other-school'), false);
      await tx`DELETE FROM fam_listings WHERE id=${id};`;
      assert.equal(await repo.ownListingExists(owner, id, school), false);
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error.cause !== rollback) throw error; }
  const remaining = await sql`SELECT id FROM fam_listings WHERE id=${id};`;
  assert.equal(remaining[0].length, 0);
  console.log('SYNTHETIC_OWN_LISTING_STATUS_PASS: scoped lookup and rollback');
} finally { await driver.close(); }
