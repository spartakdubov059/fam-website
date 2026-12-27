import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPendingImageStore } from '../media/pending-images.mjs';

test('persist cleanup record before sending bytes, including uncertain storage failures', async () => {
  const events = [];
  const sharp = () => ({
    metadata: async () => ({ format: 'png' }),
    rotate() { return this; }, resize() { return this; }, webp() { return this; },
    toBuffer: async () => Buffer.from('webp'),
  });
  const store = createPendingImageStore({ sharp, bucket: 'private-test', putObject: async ({ Key }) => {
    events.push(['write', Key]); throw new Error('storage response lost');
  } });
  const input = { userId: '11111111-1111-4111-8111-111111111111', bytes: Buffer.from('png'), contentType: 'image/png' };
  await assert.rejects(store.put({ ...input, beforeWrite: async key => {
    events.push(['registered', key]);
  } }), /storage response lost/);
  assert.equal(events[0][0], 'registered');
  assert.deepEqual(events[1], ['write', events[0][1]]);
  events.length = 0;
  await assert.rejects(store.put({ ...input, beforeWrite: async () => { throw new Error('database unavailable'); } }), /database unavailable/);
  assert.deepEqual(events, [], 'storage must not be called without a durable record');
});

test('private image store enforces per-upload limits on both source and converted WebP bytes', async () => {
  let writes = 0;
  const sharp = () => ({
    metadata: async () => ({ format: 'png' }),
    rotate() { return this; },
    resize() { return this; },
    webp() { return this; },
    toBuffer: async () => Buffer.alloc(5),
  });
  const store = createPendingImageStore({ sharp, putObject: async () => { writes++; }, bucket: 'private-test' });
  const input = { userId: '11111111-1111-4111-8111-111111111111', contentType: 'image/png' };
  await assert.rejects(store.put({ ...input, bytes: Buffer.alloc(3), maxBytes: 4 }), error => error.code === 'image_too_large');
  await assert.rejects(store.put({ ...input, bytes: Buffer.alloc(5), maxBytes: 4 }), /invalid image size/);
  assert.equal(writes, 0, 'oversized source and converted files never reach object storage');
});

test('private image store rejects a declared MIME type that does not match the decoded format', async () => {
  let writes = 0;
  const sharp = () => ({ metadata: async () => ({ format: 'png' }) });
  const store = createPendingImageStore({ sharp, putObject: async () => { writes++; }, bucket: 'private-test' });
  await assert.rejects(store.put({ userId: '11111111-1111-4111-8111-111111111111',
    contentType: 'image/jpeg', bytes: Buffer.from([1, 2, 3]) }), error => error.code === 'invalid_image');
  assert.equal(writes, 0);
});

test('private image store retries WebP conversion until the gateway response size limit is met', async () => {
  const qualities = [];
  const stored = [];
  const sharp = () => ({
    metadata: async () => ({ format: 'jpeg' }),
    rotate() { return this; },
    resize(options) { this.dimensions = options.width; return this; },
    webp(options) { qualities.push({ quality: options.quality, width: this.dimensions }); return this; },
    toBuffer: async () => Buffer.alloc(qualities.length === 1 ? 11 : 8),
  });
  const store = createPendingImageStore({ sharp, putObject: async input => stored.push(input), bucket: 'private-test', maxOutputBytes: 10 });
  const result = await store.put({ userId: '11111111-1111-4111-8111-111111111111', contentType: 'image/jpeg',
    bytes: Buffer.from([1, 2, 3]), maxBytes: 20 });
  assert.equal(result.bytes, 8);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].Body.length, 8);
  assert.deepEqual(qualities, [{ quality: 78, width: 1600 }, { quality: 68, width: 1600 }]);
});

test('private image store reduces dimensions after quality retries still exceed the response limit', async () => {
  const widths = [];
  const sharp = () => ({ metadata: async () => ({ format: 'png' }), rotate() { return this; },
    resize(options) { this.width = options.width; return this; }, webp() { widths.push(this.width); return this; },
    toBuffer: async function() { return Buffer.alloc(this.width === 1600 ? 1001 : 999); } });
  const store = createPendingImageStore({ sharp, putObject: async () => {}, bucket: 'private-test', maxOutputBytes: 1000 });
  const result = await store.put({ userId: '11111111-1111-4111-8111-111111111111', contentType: 'image/png',
    bytes: Buffer.from([1, 2, 3]), maxBytes: 2000 });
  assert.equal(result.bytes, 999);
  assert.deepEqual(widths, [1600, 1600, 1400]);
});

test('private image store refuses output that cannot fit the configured gateway response budget', async () => {
  const sharp = () => ({ metadata: async () => ({ format: 'webp' }), rotate() { return this; }, resize() { return this; },
    webp() { return this; }, toBuffer: async () => Buffer.alloc(11) });
  const store = createPendingImageStore({ sharp, putObject: async () => assert.fail('oversized image must not be stored'),
    bucket: 'private-test', maxOutputBytes: 10 });
  await assert.rejects(store.put({ userId: '11111111-1111-4111-8111-111111111111', contentType: 'image/webp',
    bytes: Buffer.from([1, 2, 3]), maxBytes: 20 }), error => error.code === 'image_too_large');
});

test('migration uploads use a stable owner-scoped key and conditional write', async () => {
  const writes = [];
  const bytes = Buffer.from('synthetic source bytes');
  const webp = Buffer.from('synthetic webp bytes');
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  const sharp = () => ({ metadata: async () => ({ format: 'png' }), rotate() { return this; }, resize() { return this; },
    webp() { return this; }, toBuffer: async () => webp });
  const store = createPendingImageStore({ sharp, putObject: async input => { writes.push(input); return { created: writes.length === 1 }; }, bucket: 'private-test' });
  const input = { userId: '11111111-1111-4111-8111-111111111111', bytes, contentType: 'image/png',
    idempotencyKey: 'a'.repeat(32), sourceSha256: sha256(bytes) };
  const first = await store.put(input), retry = await store.put(input);
  assert.equal(first.key, retry.key);
  assert.match(first.key, /^pending\/11111111-1111-4111-8111-111111111111\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}\.webp$/);
  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.equal(first.sha256, sha256(webp));
  assert.equal(first.sourceSha256, sha256(bytes));
  assert.equal(writes[0].IfNoneMatch, '*');
  assert.equal(writes[1].IfNoneMatch, '*');
  await assert.rejects(store.put({ ...input, idempotencyKey: 'not-a-digest' }), /invalid image idempotency key/);
  await assert.rejects(store.put({ ...input, sourceSha256: '0'.repeat(64) }), /invalid source image digest/);
});
