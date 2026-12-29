import { isSyntheticReplayEndpoint } from './synthetic-loopback-endpoint.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

// The fixture exists only inside a transaction that is deliberately rolled back.
const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
if (process.env.FAM_RU_SYNTHETIC_AVATAR_REPLAY !== '1' || !isSyntheticReplayEndpoint(endpoint))
  throw Error('Disposable loopback YDB required');
if (endpoint.includes(':2243/')) {
  const identity = process.env.FAM_RU_STAGING_RUN_ID;
  if (!/^[a-f0-9]{32}$/.test(identity || '')
      || await (await fetch('http://127.0.0.1:4222/local-ready')).text() !== identity)
    throw Error('Local staging identity required');
}
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
const user = randomUUID(), id = randomUUID(), school = 'synthetic-avatar-replay';
const key = `pending/${user}/${randomUUID()}.webp`;
const rollback = Error('synthetic fixture rollback');
try {
  await driver.ready();
  const sql = query(driver);
  try {
    await sql.begin(async tx => {
      await tx`INSERT INTO fam_avatar_reviews
        (id,user_id,school_id,image_key,status,created_at,reviewed_by,reviewed_at)
        VALUES (${id},${user},${school},${key},'pending',CurrentUtcTimestamp(),'',NULL);`;
      const repo = createYdbListingsRepository(Object.assign((...args) => tx(...args), { begin: callback => callback(tx) }));
      assert.deepEqual(await repo.createAvatarReview({ userId: user, schoolId: school, imageKey: key }), { id, status: 'pending' });
      assert.deepEqual(await repo.findAvatarReviewSubmission({ userId: user, schoolId: school, imageKey: key }), { id, status: 'pending' });
      await tx`UPDATE fam_avatar_reviews SET status='rejected' WHERE id=${id};`;
      assert.deepEqual(await repo.findAvatarReviewSubmission({ userId: user, schoolId: school, imageKey: key }), { id, status: 'rejected' });
      await tx`UPDATE fam_avatar_reviews SET status='pending' WHERE id=${id};`;
      assert.equal(await repo.createAvatarReview({ userId: user, schoolId: 'other-school', imageKey: key }), null);
      assert.equal(await repo.createAvatarReview({ userId: user, schoolId: school, imageKey: key + 'other' }), null);
      throw rollback;
    });
    throw Error('rollback was not requested');
  } catch (error) { if (error !== rollback && error.cause !== rollback) throw error; }
  const remaining = await sql`SELECT id FROM fam_avatar_reviews WHERE id=${id};`;
  assert.equal(remaining[0].length, 0);
  console.log('SYNTHETIC_AVATAR_REPLAY_PASS: same pending request, ownership checks, rolled-back fixture');
} finally { await driver.close(); }
