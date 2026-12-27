import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';
import { createMediaApi } from '../app/backend/services/media-api.mjs';
import { createS3PendingImageStore } from '../app/backend/media/s3-pending-store.mjs';

// Run only against the disposable loopback YDB created by the test workflow.
const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT || 'grpc://127.0.0.1:2136/local';
if (!/^grpc:\/\/127\.0\.0\.1:[0-9]{4,5}\/local$/.test(endpoint)) throw Error('local synthetic YDB required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
try {
  await driver.ready();
  const sql = query(driver), repository = createYdbListingsRepository(sql);
  const owner = randomUUID(), key = `pending/${owner}/${randomUUID()}.webp`;
  assert.equal(await repository.registerPendingImageReplay(owner, key), true);
  assert.equal(await repository.registerPendingImageReplay(owner, key), true);
  await sql`UPDATE fam_pending_media SET status = 'linked' WHERE object_key = ${key};`;
  assert.equal(await repository.registerPendingImageReplay(owner, key), false);
  await sql`UPDATE fam_pending_media SET status = 'pending', created_at = Unwrap(CurrentUtcTimestamp() - Interval('P2D')) WHERE object_key = ${key};`;
  await assert.rejects(repository.registerPendingImageReplay(owner, key), 'expired registration must not be overwritten');
  await assert.rejects(repository.registerPendingImageReplay(randomUUID(), key), TypeError);
  const objects = new Map();
  let loseResponse = true;
  const store = createS3PendingImageStore({ FAM_RU_S3_ENDPOINT: 'http://127.0.0.1:9000', FAM_RU_S3_BUCKET: 'synthetic',
    FAM_RU_S3_ACCESS_KEY_ID: 'synthetic', FAM_RU_S3_SECRET_ACCESS_KEY: 'synthetic' }, {
    send: async input => {
      if (objects.has(input.Key)) throw Object.assign(Error('already exists'), { name: 'PreconditionFailed' });
      objects.set(input.Key, Buffer.from(input.Body));
      if (loseResponse) { loseResponse = false; throw Error('response lost after write'); }
    },
    get: async input => { const body = objects.get(input.Key); return {
      ContentType: 'image/webp', ContentLength: body.length, Body: Readable.from([body]) }; },
  });
  try {
    const api = createMediaApi({ authenticate: async () => ({}), resolveActor: async () => ({ id: owner }),
      repository, pendingImages: store });
    const png = color => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toBuffer();
    const upload = async bytes => {
      const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/api/v1/avatars/media/pending';
      req.headers = { 'content-type': 'image/png', 'x-upload-id': 'a'.repeat(32) }; return api(req);
    };
    const original = await png('#336699');
    assert.equal((await upload(original)).status, 503);
    const before = [...objects.entries()].map(([key, bytes]) => [key, Buffer.from(bytes)]);
    const retry = await upload(original);
    assert.equal(retry.status, 201);
    assert.equal(retry.body.image.key, before[0][0]);
    assert.equal((await upload(await png('#ff0000'))).status, 503);
    assert.deepEqual([...objects.entries()], before, 'conflicting retries must preserve the original object');
  } finally { await store.close(); }
  console.log('PENDING_IMAGE_REPLAY_YDB_PASS');
} finally { await driver.close(); }
