// Disposable CI only. Never accepts a remote endpoint or production credentials.
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createS3PendingImageStore } from '../../app/backend/media/s3-pending-store.mjs';
const require = createRequire(new URL('../../app/backend/package.json', import.meta.url));
const { S3Client, CreateBucketCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const sharp = require('sharp');

if (process.env.FAM_RU_SYNTHETIC_S3_CI !== '1') throw Error('DISPOSABLE_S3_REQUIRED');
const endpoint = new URL(process.env.FAM_RU_TEST_S3_ENDPOINT);
if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || !endpoint.port
    || endpoint.origin !== process.env.FAM_RU_TEST_S3_ENDPOINT) throw Error('LOOPBACK_S3_REQUIRED');
const bucket = 'synthetic-' + randomUUID();
const credentials = { accessKeyId: 'synthetic-test-user', secretAccessKey: 'synthetic-test-password' };
const client = new S3Client({ endpoint: endpoint.origin, region: 'us-east-1', forcePathStyle: true, credentials });
const store = createS3PendingImageStore({ FAM_RU_S3_ENDPOINT: endpoint.origin, FAM_RU_S3_BUCKET: bucket,
  FAM_RU_S3_REGION: 'us-east-1', FAM_RU_S3_ACCESS_KEY_ID: credentials.accessKeyId,
  FAM_RU_S3_SECRET_ACCESS_KEY: credentials.secretAccessKey });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
try {
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  assert.equal(await store.checkAvailability(), true);
  const owner = randomUUID(), idempotencyKey = '1'.repeat(32);
  const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#356789' } }).png().toBuffer();
  const input = { userId: owner, bytes: png, contentType: 'image/png', idempotencyKey };
  const registered = [];
  const first = await store.put({ ...input, beforeWrite: key => registered.push(key) });
  assert.deepEqual(registered, [first.key]);
  assert.equal(first.created, true);
  const bytes = await store.get(first.key);
  assert.equal(hash(bytes), first.sha256);
  assert.equal((await sharp(bytes).metadata()).format, 'webp');
  const metadata = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: first.key }));
  assert.equal(metadata.ServerSideEncryption, 'AES256');
  const anonymous = await fetch(endpoint.origin + '/' + bucket + '/' + first.key);
  assert.equal(anonymous.status, 403);
  const retry = await store.put(input);
  assert.equal(retry.key, first.key); assert.equal(retry.created, false);
  assert.equal(await store.putVerifiedPrivateImage({ key: first.key, bytes, sha256: first.sha256 }), false);
  assert.deepEqual(await store.listUserObjects(owner), [first.key]);
  assert.deepEqual(await store.listUserObjects(randomUUID()), []);
  await assert.rejects(store.delete(first.key, randomUUID()), TypeError);
  assert.deepEqual(await store.get(first.key), bytes);
  assert.equal(await store.delete(first.key, owner), true);
  assert.deepEqual(await store.listUserObjects(owner), []);
  console.log('SYNTHETIC_S3_MEDIA_PASS: signed private upload, encryption, retry, readback, scoped inventory and deletion');
} finally {
  store.close(); client.destroy();
}
