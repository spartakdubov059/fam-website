import test from 'node:test';
import './yandex-bearer-storage.test.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { createS3PendingImageStore } from '../media/s3-pending-store.mjs';
const env = { FAM_RU_S3_ENDPOINT: 'https://storage.example.invalid', FAM_RU_S3_BUCKET: 'private-test', FAM_RU_S3_ACCESS_KEY_ID: 'synthetic', FAM_RU_S3_SECRET_ACCESS_KEY: 'synthetic' };
async function archivedEventImage(ownerId, sourceKey = `${ownerId}/event-1/photo.png`) {
  const bytes = await sharp({ create: { width: 20, height: 12, channels: 3, background: '#336699' } }).png().toBuffer();
  const digest = createHash('sha256').update(bytes).digest('hex');
  const keyDigest = createHash('sha256').update(sourceKey).digest('hex').slice(0, 20);
  return { source_key: sourceKey, owner_id: ownerId,
    target_key: `legacy-event-images/${ownerId}/${keyDigest}-${digest}.png`,
    content_type: 'image/png', size: bytes.length, sha256: digest, bytes };
}
test('S3 adapter passes transformed image to the configured private bucket', async () => {
  let request;
  const store = createS3PendingImageStore(env, { send: async (input) => { request = input; } });
  const bytes = await sharp({ create: { width: 20, height: 12, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  const result = await store.put({ userId: '11111111-1111-4111-8111-111111111111', bytes, contentType: 'image/jpeg' });
  assert.equal(request.Bucket, 'private-test');
  assert.equal(request.ContentType, 'image/webp');
  assert.equal(request.ServerSideEncryption, 'AES256');
  assert.equal((await sharp(request.Body).metadata()).format, 'webp');
  assert.match(result.key, /^pending\//);
  await store.close();
});

test('S3 archive writer preserves validated event image bytes under a private owner key', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const image = await archivedEventImage(ownerId);
  let request;
  const store = createS3PendingImageStore(env, {
    send: async input => { request = input; },
    get: async input => {
      assert.equal(input.Key, image.target_key);
      return { ContentType: request.ContentType, ContentLength: request.Body.length, Body: Readable.from([request.Body]) };
    },
  });
  const result = await store.putArchivedEventImage(image);
  assert.equal(result.created, true);
  assert.equal(result.owner_id, ownerId);
  assert.equal(result.target_key, image.target_key);
  assert.deepEqual(request.Body, image.bytes, 'archived source bytes are not resized or re-encoded');
  assert.equal(request.Bucket, env.FAM_RU_S3_BUCKET);
  assert.equal(request.Key, image.target_key);
  assert.equal(request.ContentType, 'image/png');
  assert.equal(request.ServerSideEncryption, 'AES256');
  assert.equal(request.IfNoneMatch, '*');
  await store.close();
});

test('archive backup reads only scoped keys and verifies content and size', async () => {
  const owner = '11111111-1111-4111-8111-111111111111';
  const image = await archivedEventImage(owner);
  const id = image.target_key.split('/').at(-1);
  let corrupt = false, missing = false, calls = 0;
  const store = createS3PendingImageStore(env, { get: async input => {
    calls++;
    assert.equal(input.Key,image.target_key);
    if (missing) throw Object.assign(Error('missing'),{name:'NoSuchKey'});
    const bytes = corrupt ? Buffer.alloc(image.size) : image.bytes;
    return {ContentType:image.content_type,ContentLength:bytes.length,Body:Readable.from([bytes])};
  } });
  await assert.rejects(store.getArchivedEventImage(owner,'../other'),/invalid archived event image reference/);
  assert.equal(calls,0);
  assert.deepEqual(await store.getArchivedEventImage(owner,id),image.bytes);
  corrupt = true;
  await assert.rejects(store.getArchivedEventImage(owner,id),/invalid archived event image bytes/);
  missing = true;
  assert.equal(await store.getArchivedEventImage(owner,id),null);
  await store.close();
});

test('new archive writes require verified readback and retry without overwriting', async () => {
  const image = await archivedEventImage('11111111-1111-4111-8111-111111111111');
  let written, corrupted = true;
  const store = createS3PendingImageStore(env, {
    send: async input => {
      if (written) throw Object.assign(new Error('conditional conflict'), { name: 'PreconditionFailed' });
      written = Buffer.from(input.Body);
    },
    get: async () => ({ ContentType: image.content_type, ContentLength: written.length,
      Body: Readable.from([corrupted ? Buffer.alloc(written.length) : written]) }),
  });
  await assert.rejects(store.putArchivedEventImage(image), /different or invalid bytes/);
  assert.deepEqual(written, image.bytes);
  corrupted = false;
  assert.equal((await store.putArchivedEventImage(image)).created, false);
  await store.close();
});

test('archive writer accepts AVIF decoded by Sharp as HEIF with AV1 compression', async () => {
  const owner = '11111111-1111-4111-8111-111111111111';
  const bytes = await sharp({ create:{ width:8, height:8, channels:3, background:'#336699' } }).avif().toBuffer();
  const hash = value => createHash('sha256').update(value).digest('hex');
  const source = owner + '/event/photo.avif', digest = hash(bytes);
  const image = { source_key:source, owner_id:owner, target_key:'legacy-event-images/'+owner+'/'+hash(source).slice(0,20)+'-'+digest+'.avif',
    content_type:'image/avif', size:bytes.length, sha256:digest, bytes };
  let stored;
  const store = createS3PendingImageStore(env, {
    send:async input=>{stored=input;},
    get:async()=>({ContentType:stored.ContentType,ContentLength:stored.Body.length,Body:Readable.from([stored.Body])}),
  });
  assert.equal((await store.putArchivedEventImage(image)).created,true);
  assert.deepEqual(stored.Body,bytes);
  await store.close();
});

test('S3 archive writer rejects forged ownership, digest, key, format, and oversized input before writes', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const image = await archivedEventImage(ownerId);
  let writes = 0;
  const store = createS3PendingImageStore(env, { send: async () => { writes++; } });
  await assert.rejects(store.putArchivedEventImage({ ...image, source_key: '22222222-2222-4222-8222-222222222222/event/photo.png' }), /owner mismatch/);
  await assert.rejects(store.putArchivedEventImage({ ...image, bytes: Buffer.from('different') }), /invalid archived event image/);
  await assert.rejects(store.putArchivedEventImage({ ...image, target_key: `pending/${ownerId}/image.webp` }), /invalid archived event image target key/);
  await assert.rejects(store.putArchivedEventImage({ ...image, content_type: 'image/svg+xml' }), /invalid archived event image format/);
  await assert.rejects(store.putArchivedEventImage({ ...image, bytes: Buffer.alloc(16 * 1024 * 1024 + 1), size: 16 * 1024 * 1024 + 1 }), /invalid archived event image/);
  assert.equal(writes, 0);
  await store.close();
});

test('S3 archive retry verifies existing bytes and refuses a conflicting private object', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const image = await archivedEventImage(ownerId);
  const store = createS3PendingImageStore(env, {
    send: async () => { const error = new Error('conditional write conflict'); error.name = 'PreconditionFailed'; throw error; },
    get: async input => {
      assert.equal(input.Bucket, env.FAM_RU_S3_BUCKET);
      assert.equal(input.Key, image.target_key);
      return { ContentType: image.content_type, ContentLength: image.bytes.length, Body: Readable.from([image.bytes]) };
    },
  });
  assert.equal((await store.putArchivedEventImage(image)).created, false);
  await store.close();

  const conflict = createS3PendingImageStore(env, {
    send: async () => { const error = new Error('conditional write conflict'); error.name = 'PreconditionFailed'; throw error; },
    get: async () => ({ ContentType: image.content_type, ContentLength: image.bytes.length, Body: Readable.from([Buffer.from('different')]) }),
  });
  await assert.rejects(conflict.putArchivedEventImage(image), /different or invalid bytes/);
  await conflict.close();
});

test('S3 archive listing and download URL stay under one owner prefix and expire quickly', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const id = `${'a'.repeat(20)}-${'b'.repeat(64)}.png`;
  const requests = [];
  const store = createS3PendingImageStore(env, {
    list: async input => { requests.push(['list', input]); return { Contents: [{ Key: `legacy-event-images/${ownerId}/${id}` }], IsTruncated: false }; },
    head: async input => { requests.push(['head', input]); return { ContentType: 'image/png', ContentLength: 2048 }; },
    signUrl: async (input, expiresIn) => { requests.push(['sign', input, expiresIn]); return `https://storage.example.invalid/${input.Key}?X-Amz-Expires=${expiresIn}`; },
  });
  assert.deepEqual(await store.listArchivedEventImageIds(ownerId), [id]);
  const url = await store.createArchivedEventImageUrl(ownerId, id);
  assert.equal(url, `https://storage.example.invalid/legacy-event-images/${ownerId}/${id}?X-Amz-Expires=60`);
  assert.equal(requests[0][1].Prefix, `legacy-event-images/${ownerId}/`);
  assert.equal(requests[1][1].Key, `legacy-event-images/${ownerId}/${id}`);
  assert.equal(requests[2][1].ResponseCacheControl, 'private, no-store');
  assert.equal(requests[2][2], 60);
  await assert.rejects(store.createArchivedEventImageUrl(ownerId, '../private.png'), /invalid archived event image reference/);
  await store.close();
});

test('S3 archive inventory rejects keys outside the authenticated owner prefix', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const store = createS3PendingImageStore(env, { list: async () => ({ Contents: [
    { Key: `legacy-event-images/22222222-2222-4222-8222-222222222222/${'a'.repeat(20)}-${'b'.repeat(64)}.png` },
  ], IsTruncated: false }) });
  await assert.rejects(store.listArchivedEventImageIds(ownerId), /unexpected archived event image key/);
  await assert.rejects(store.listArchivedEventImageIds('../../other'), /invalid archived image owner/);
  await store.close();
});

test('pinned AWS signer produces a short-lived Yandex Object Storage GET URL without network access', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const id = `${'a'.repeat(20)}-${'b'.repeat(64)}.png`;
  const store = createS3PendingImageStore({ ...env, FAM_RU_S3_ENDPOINT: 'https://storage.yandexcloud.net' }, {
    head: async () => ({ ContentType: 'image/png', ContentLength: 2048 }),
  });
  const url = new URL(await store.createArchivedEventImageUrl(ownerId, id));
  assert.equal(url.origin, 'https://storage.yandexcloud.net');
  assert.equal(url.pathname, `/private-test/legacy-event-images/${ownerId}/${id}`);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '60');
  assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(url.searchParams.get('X-Amz-Credential')?.split('/')[2], 'ru-central1');
  assert.ok(url.searchParams.get('X-Amz-Signature'));
  assert.equal(url.searchParams.get('response-cache-control'), 'private, no-store');
  await store.close();
});
test('S3 adapter fails closed without explicit credentials or with unsafe remote HTTP', () => {
  assert.throws(() => createS3PendingImageStore({}), /not configured/);
  assert.throws(() => createS3PendingImageStore({ ...env, FAM_RU_S3_ENDPOINT: 'http://storage.example.invalid' }), /HTTPS/);
});

test('S3 idempotent retry accepts only the same private object after a conditional-write conflict', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const bytes = await sharp({ create: { width: 20, height: 12, channels: 3, background: '#336699' } }).png().toBuffer();
  let stored;
  let putCount = 0;
  const store = createS3PendingImageStore(env, {
    send: async input => {
      putCount += 1;
      if (stored) {
        const error = new Error('precondition failed'); error.name = 'PreconditionFailed'; error.$metadata = { httpStatusCode: 412 }; throw error;
      }
      stored = { body: Buffer.from(input.Body), contentType: input.ContentType };
    },
    get: async input => {
      assert.equal(input.Bucket, env.FAM_RU_S3_BUCKET);
      assert.ok(stored);
      return { ContentType: stored.contentType, ContentLength: stored.body.length, Body: Readable.from([stored.body]) };
    },
  });
  const input = { userId, bytes, contentType: 'image/png', idempotencyKey: 'b'.repeat(32) };
  const first = await store.put(input);
  const retry = await store.put(input);
  assert.equal(first.key, retry.key);
  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.equal(putCount, 2);
  await store.close();
});

test('S3 idempotent retry rejects a conflicting object at the same deterministic key', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const bytes = await sharp({ create: { width: 20, height: 12, channels: 3, background: '#336699' } }).png().toBuffer();
  const store = createS3PendingImageStore(env, {
    send: async () => { const error = new Error('precondition failed'); error.name = 'PreconditionFailed'; throw error; },
    get: async () => ({ ContentType: 'image/webp', ContentLength: 3, Body: Readable.from([Buffer.from('bad')]) }),
  });
  await assert.rejects(store.put({ userId, bytes, contentType: 'image/png', idempotencyKey: 'c'.repeat(32) }),
    /different bytes|incompatible object/);
  await store.close();
});

test('S3 photo reads validate scoped keys and byte content before returning bytes', async () => {
  let request;
  const store = createS3PendingImageStore(env, { get: async input => {
    request = input;
    return { ContentType: 'image/webp', ContentLength: 4, Body: Readable.from([Uint8Array.from([1, 2]), Uint8Array.from([3, 4])]) };
  } });
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  assert.deepEqual([...await store.get(key)], [1, 2, 3, 4]);
  assert.equal(request.Bucket, 'private-test');
  assert.equal(request.Key, key);
  await assert.rejects(store.get('pending/../../private.webp'), /invalid private image key/);
  await store.close();
});

test('S3 photo reads reject objects that could exceed the Yandex API Gateway response limit', async () => {
  let bodyRead = false;
  const store = createS3PendingImageStore(env, { get: async () => ({ ContentType: 'image/webp', ContentLength: 2 * 1024 * 1024 + 1,
    Body: { transformToByteArray: async () => { bodyRead = true; return new Uint8Array(); } } }) });
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  await assert.rejects(store.get(key), /invalid private image object/);
  assert.equal(bodyRead, false, 'declared oversized object is rejected before buffering');
  await store.close();
});

test('S3 photo reads reject truncated streams even when the declared size is valid', async () => {
  const store = createS3PendingImageStore(env, { get: async () => ({
    ContentType: 'image/webp', ContentLength: 4, Body: Readable.from([Buffer.from([1, 2, 3])]),
  }) });
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  await assert.rejects(store.get(key), /invalid private image object/);
  await store.close();
});

test('S3 photo reads stop a streamed object when actual bytes exceed its declared length and size limit', async () => {
  let secondChunkRead = false;
  let streamClosed = false;
  const body = {
    async *[Symbol.asyncIterator]() {
      try {
        yield Buffer.alloc(2 * 1024 * 1024 + 1);
        secondChunkRead = true;
        yield Buffer.from([1]);
      } finally {
        streamClosed = true;
      }
    },
  };
  const store = createS3PendingImageStore(env, { get: async () => ({
    ContentType: 'image/webp', ContentLength: 1, Body: body,
  }) });
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  await assert.rejects(store.get(key), /invalid private image object/);
  assert.equal(secondChunkRead, false, 'stream is not consumed after crossing the byte limit');
  assert.equal(streamClosed, true, 'overflow closes the stream iterator');
  await store.close();
});

test('S3 pending image deletion accepts only scoped image keys', async () => {
  let request;
  const store = createS3PendingImageStore(env, { remove: async input => { request = input; } });
  const key = 'pending/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
  assert.equal(await store.delete(key), true);
  assert.deepEqual(request, { Bucket: 'private-test', Key: key });
  await assert.rejects(store.delete('pending/../../private.webp'), /invalid private image key/);
  await store.close();
});

test('S3 account inventory includes linked private media and rejects foreign keys', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const linkedKey = `pending/${userId}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const store = createS3PendingImageStore(env, { list: async () => ({ Contents: [], IsTruncated: false }) });
  assert.deepEqual(await store.listAccountObjects(userId, [linkedKey]), [linkedKey]);
  await assert.rejects(store.listAccountObjects(userId, ['pending/22222222-2222-4222-8222-222222222222/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp']), /unexpected account media key/);
  await store.close();
});

test('S3 account inventory paginates only validated objects below the account prefix', async () => {
  const requests = [];
  const userId = '11111111-1111-4111-8111-111111111111';
  const key = `pending/${userId}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp`;
  const store = createS3PendingImageStore(env, { list: async input => {
    requests.push(input);
    return requests.length === 1
      ? { Contents: [{ Key: key }], IsTruncated: true, NextContinuationToken: 'next-page' }
      : { Contents: [], IsTruncated: false };
  } });
  assert.deepEqual(await store.listUserObjects(userId), [key]);
  assert.equal(requests[0].Prefix, `pending/${userId}/`);
  assert.equal(requests[1].ContinuationToken, 'next-page');
  await assert.rejects(store.listUserObjects('../../other'), /invalid image owner/);
  await store.close();
});

test('S3 account inventory rejects incomplete or malformed pagination metadata', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  for (const response of [
    { Contents: [] },
    { Contents: [], IsTruncated: 'false' },
    { Contents: {}, IsTruncated: false },
    { Contents: [], IsTruncated: true },
  ]) {
    const store = createS3PendingImageStore(env, { list: async () => response });
    await assert.rejects(store.listUserObjects(userId), /incomplete account image inventory/);
    await store.close();
  }
});

test('bucket availability fails closed on an authenticated check failure', async () => {
  let bucket;
  const store = createS3PendingImageStore(env, { checkBucket: async input => { bucket = input.Bucket; } });
  assert.equal(await store.checkAvailability(), true);
  assert.equal(bucket, 'private-test');
  store.close();
  const unavailable = createS3PendingImageStore(env, { checkBucket: async () => { throw Error('unavailable'); } });
  assert.equal(await unavailable.checkAvailability(), false);
  unavailable.close();
});

test('account inventory includes archived event photos and deletes only valid object keys', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const pending = `pending/${userId}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp`;
  const archive = `legacy-event-images/${userId}/${'a'.repeat(20)}-${'b'.repeat(64)}.png`;
  const deleted = [];
  const store = createS3PendingImageStore(env, {
    list: async ({ Prefix }) => ({ IsTruncated: false, Contents: [{ Key: Prefix.startsWith('pending/') ? pending : archive }] }),
    remove: async input => deleted.push(input.Key),
  });
  assert.deepEqual(await store.listAccountObjects(userId), [pending, archive]);
  await assert.rejects(store.delete(archive), /invalid private image key/);
  await assert.rejects(store.delete(archive, '22222222-2222-4222-8222-222222222222'), /invalid private image key/);
  assert.equal(await store.delete(archive, userId), true);
  assert.deepEqual(deleted, [archive]);
  await assert.rejects(store.delete(archive + '/extra'), /invalid private image key/);
  await store.close();
});

test('account inventory fails closed when archived photo listing is incomplete', async () => {
  const store = createS3PendingImageStore(env, { list: async ({ Prefix }) => Prefix.startsWith('pending/')
    ? { IsTruncated: false, Contents: [] } : { IsTruncated: true, Contents: [] } });
  await assert.rejects(store.listAccountObjects('11111111-1111-4111-8111-111111111111'), /incomplete archived event image inventory/);
  await store.close();
});

test('verified private image restore preserves bytes and refuses corrupt or conflicting objects', async () => {
  const key = 'pending/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222.webp';
  const bytes = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#123456' } }).webp().toBuffer();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let saved, request;
  const store = createS3PendingImageStore(env, {
    send: async input => {
      request = input;
      if (saved) throw Object.assign(new Error('exists'), { name: 'PreconditionFailed' });
      saved = Buffer.from(input.Body);
    },
    get: async () => ({ ContentType: 'image/webp', ContentLength: saved.length, Body: Readable.from([saved]) }),
  });
  assert.equal(await store.putVerifiedPrivateImage({ key, bytes, sha256 }), true);
  assert.equal(request.IfNoneMatch, '*'); assert.equal(request.ServerSideEncryption, 'AES256');
  assert.deepEqual(saved, bytes);
  assert.equal(await store.putVerifiedPrivateImage({ key, bytes, sha256 }), false);
  await assert.rejects(store.putVerifiedPrivateImage({ key: '../bad', bytes, sha256 }), TypeError);
  await assert.rejects(store.putVerifiedPrivateImage({ key, bytes, sha256: '0'.repeat(64) }), TypeError);
  const corrupt = Buffer.from('not a valid webp image');
  await assert.rejects(store.putVerifiedPrivateImage({ key, bytes: corrupt,
    sha256: createHash('sha256').update(corrupt).digest('hex') }), TypeError);
  saved = Buffer.from(bytes); saved[0] ^= 1;
  await assert.rejects(store.putVerifiedPrivateImage({ key, bytes, sha256 }), /different bytes/);
  store.close();
});
