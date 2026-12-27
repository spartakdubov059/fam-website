import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_FAVORITE_WRITE !== '1' || endpoint !== 'grpc://127.0.0.1:2222/local')
  throw Error('Disposable local preview YDB required');
const runId = process.env.FAM_RU_STAGING_RUN_ID;
if (!/^[a-f0-9]{32}$/.test(runId || '')
    || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== runId)
  throw Error('Local preview identity required');

const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const listing = randomUUID(), owner = randomUUID(), user = randomUUID();
const school = 'synthetic-favorite-write-' + randomUUID();
const rollback = Error('intentional synthetic rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      await tx`INSERT INTO fam_listings
        (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
        VALUES (${listing},${owner},${school},'Тест','Синтетическое объявление','Учёба','Бесплатно',false,'','','',0,'','none','active',CurrentUtcTimestamp());`;
      const shared = Object.assign((...args) => tx(...args), { begin: callback => callback(tx) });
      const repo = createYdbListingsRepository(shared);
      assert.equal(await repo.setFavorite(user, listing, true, 'other-school'), false);
      assert.equal(await repo.setFavorite(user, listing, true, school), true);
      const first = (await tx`SELECT CAST(CAST(created_at AS Uint64) AS Utf8) AS stamp
        FROM fam_favorites WHERE user_id=${user} AND listing_id=${listing};`)[0];
      assert.equal(first.length, 1);
      assert.equal(await repo.setFavorite(user, listing, true, school), true);
      const second = (await tx`SELECT CAST(CAST(created_at AS Uint64) AS Utf8) AS stamp
        FROM fam_favorites WHERE user_id=${user} AND listing_id=${listing};`)[0];
      assert.deepEqual(second, first);
      await tx`UPDATE fam_listings SET status='pending' WHERE id=${listing};`;
      assert.equal(await repo.setFavorite(randomUUID(), listing, true, school), false);
      throw rollback;
    });
    throw Error('Rollback was not requested');
  } catch (error) {
    if (error !== rollback && !String(error?.cause?.message || '').includes(rollback.message)) throw error;
  }
  const remaining = (await sql`SELECT id FROM fam_listings WHERE id=${listing};`)[0];
  const favorites = (await sql`SELECT listing_id FROM fam_favorites WHERE user_id=${user} AND listing_id=${listing};`)[0];
  assert.deepEqual(remaining, []);
  assert.deepEqual(favorites, []);
  console.log('SYNTHETIC_FAVORITE_WRITE_PASS: scope, repeat, timestamp, inactive, rollback');
} finally { await driver.close(); }
