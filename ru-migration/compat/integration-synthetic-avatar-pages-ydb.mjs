import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

if (process.env.FAM_RU_SYNTHETIC_AVATAR_PAGES !== '1'
    || process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT !== 'grpc://127.0.0.1:2222/local')
  throw Error('Disposable local preview YDB required');
const runId = process.env.FAM_RU_STAGING_RUN_ID;
if (!/^[a-f0-9]{32}$/.test(runId || '')
    || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== runId)
  throw Error('Local preview identity required');
const driver = new Driver('grpc://127.0.0.1:2222/local', { 'ydb.sdk.enable_discovery': false });
const school = 'synthetic-avatar-pages-' + randomUUID(), ids = Array.from({ length: 101 }, () => randomUUID()).sort();
const rollback = Error('synthetic rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      for (const id of ids) {
        const user = randomUUID();
        await tx`INSERT INTO fam_avatar_reviews (id,user_id,school_id,image_key,status,created_at,reviewed_by,reviewed_at)
          VALUES (${id},${user},${school},'synthetic','pending',Unwrap(CAST('2026-01-01T00:00:00Z' AS Timestamp)),'',NULL);`;
      }
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      const first = await repo.listPendingAvatarReviewsPage(school);
      assert.equal(first.has_more, true);
      assert.deepEqual(first.requests.map(row => row.id), ids.slice(0, 100));
      const second = await repo.listPendingAvatarReviewsPage(school, first.next_cursor);
      assert.deepEqual(second.requests.map(row => row.id), ids.slice(100));
      assert.equal(second.has_more, false);
      assert.deepEqual((await repo.listPendingAvatarReviewsPage('other-school')).requests, []);
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error?.cause !== rollback) throw error; }
  assert.deepEqual((await sql`SELECT id FROM fam_avatar_reviews WHERE school_id=${school} LIMIT 1;`)[0], []);
  console.log('SYNTHETIC_AVATAR_PAGES_PASS: 101 reviews, ties, school scope, rollback');
} finally { await driver.close(); }
