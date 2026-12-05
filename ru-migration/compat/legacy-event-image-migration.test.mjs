import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLegacyEventImageBatch } from './legacy-event-image-migration.mjs';

const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';
const inspectPng = async bytes => bytes.equals(Buffer.from('synthetic-png'))
  ? { format: 'png', width: 3, height: 2 }
  : { format: 'unknown', width: 0, height: 0 };
const map = (objects, options = {}) => mapLegacyEventImageBatch(objects, {
  targetProfileIds: new Set([ownerA, ownerB]), inspectImage: inspectPng,
  maxBytes: 128, maxTotalBytes: 1024, ...options,
});

test('maps owner-folder archive objects to deterministic private keys and preserves source bytes', async () => {
  const bytes = Buffer.from('synthetic-png');
  const result = await map([
    { key: `${ownerA}/event-1/photo.png`, bytes },
    { key: `${ownerB}/event-2/photo.png`, bytes: Buffer.from('synthetic-png') },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.live_cutover_authorized, false);
  assert.equal(result.images.length, 2);
  assert.equal(result.images[0].owner_id, ownerA);
  assert.match(result.images[0].target_key, new RegExp(`^legacy-event-images/${ownerA}/[a-f0-9]{20}-[a-f0-9]{64}\\.png$`));
  assert.equal(result.images[0].content_type, 'image/png');
  assert.equal(result.images[0].size, bytes.length);
  assert.deepEqual(result.images[0].bytes, bytes);
  assert.match(result.inventory_sha256, /^[a-f0-9]{64}$/);
});

test('fails closed if the source owner has no independently linked target profile', async () => {
  const result = await mapLegacyEventImageBatch([
    { key: `${ownerA}/event-1/photo.png`, bytes: Buffer.from('synthetic-png') },
  ], { targetProfileIds: new Set(), inspectImage: inspectPng, maxBytes: 128, maxTotalBytes: 1024 });
  assert.equal(result.code, 'EVENT_IMAGE_OWNER_PROFILE_UNVERIFIED');
  assert.equal(result.live_cutover_authorized, false);
});

test('rejects unsafe, ambiguous, duplicate, or non-owner-prefixed source keys', async () => {
  const bytes = Buffer.from('synthetic-png');
  for (const objects of [
    [{ key: `../${ownerA}/photo.png`, bytes }],
    [{ key: `${ownerA}/../photo.png`, bytes }],
    [{ key: `${ownerA}//photo.png`, bytes }],
    [{ key: `${ownerA}/photo%2Fsecret.png`, bytes }],
    [{ key: `not-a-profile/photo.png`, bytes }],
    [{ key: `${ownerA}/photo.png`, bytes }, { key: `${ownerA}/photo.png`, bytes }],
  ]) assert.equal((await map(objects)).ok, false);
});

test('rejects unsupported image bytes, pixel bombs, and objects above the operator limit', async () => {
  assert.equal((await map([{ key: `${ownerA}/photo.svg`, bytes: Buffer.from('<svg/>') }])).code,
    'EVENT_IMAGE_FORMAT_OR_DIMENSIONS_INVALID');
  assert.equal((await map([{ key: `${ownerA}/photo.png`, bytes: Buffer.from('synthetic-png') }], {
    inspectImage: async () => ({ format: 'png', width: 10_000, height: 10_000 }),
  })).code, 'EVENT_IMAGE_FORMAT_OR_DIMENSIONS_INVALID');
  assert.equal((await map([{ key: `${ownerA}/photo.png`, bytes: Buffer.alloc(129, 1) }])).code,
    'INVALID_EVENT_IMAGE_OBJECT');
  assert.equal((await map([{ key: `${ownerA}/photo.png`, bytes: Buffer.from('synthetic-png') }], {
    maxTotalBytes: 8,
  })).code, 'EVENT_IMAGE_BATCH_TOO_LARGE');
  assert.equal((await map([{ key: `${ownerA}/photo.png`, bytes: Buffer.from('synthetic-png') }], {
    inspectImage: async () => { throw new Error('decoder failed'); },
  })).code, 'EVENT_IMAGE_DECODE_FAILED');
});

test('batch inventory digest and target keys are independent of input order', async () => {
  const objects = [
    { key: `${ownerA}/event-1/photo.png`, bytes: Buffer.from('synthetic-png') },
    { key: `${ownerB}/event-2/photo.png`, bytes: Buffer.from('synthetic-png') },
  ];
  const first = await map(objects);
  const second = await map([...objects].reverse());
  assert.equal(first.inventory_sha256, second.inventory_sha256);
  assert.deepEqual(first.images.map(row => row.target_key), second.images.map(row => row.target_key));
});
