import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

if (process.env.FAM_RU_SYNTHETIC_LISTING_PAGES !== '1'
    || process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT !== 'grpc://127.0.0.1:2222/local')
  throw Error('Disposable local preview YDB required');
const runId = process.env.FAM_RU_STAGING_RUN_ID;
if (!/^[a-f0-9]{32}$/.test(runId || '')
    || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== runId)
  throw Error('Local preview identity required');
const driver = new Driver('grpc://127.0.0.1:2222/local', { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-listing-pages-' + randomUUID(), ids = Array.from({ length: 101 }, () => randomUUID()).sort();
const rollback = Error('synthetic rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      for (const id of ids) {
        await tx`INSERT INTO fam_listings
          (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
          VALUES (${id},${randomUUID()},${school},'Тест','Синтетическое объявление','Учёба','0',false,'','','',0,'','none','pending',
            Unwrap(CAST('2026-01-01T00:00:00Z' AS Timestamp))); `;
      }
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      const first = await repo.listPendingListingsPage(school);
      assert.equal(first.has_more, true);
      assert.deepEqual(first.listings.map(row => row.id), ids.slice(0, 100));
      const second = await repo.listPendingListingsPage(school, first.next_cursor);
      assert.deepEqual(second.listings.map(row => row.id), ids.slice(100));
      assert.equal(second.has_more, false);
      assert.deepEqual((await repo.listPendingListingsPage('other-school')).listings, []);
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error?.cause !== rollback) throw error; }
  assert.deepEqual((await sql`SELECT id FROM fam_listings WHERE school_id=${school} LIMIT 1;`)[0], []);
  console.log('SYNTHETIC_LISTING_REVIEW_PAGES_PASS: 101 listings, ties, school scope, rollback');
} finally { await driver.close(); }
