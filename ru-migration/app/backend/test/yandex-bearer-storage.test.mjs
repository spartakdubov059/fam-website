import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { createS3PendingImageStore } from '../media/s3-pending-store.mjs';
import { createYandexBearerS3Client } from '../media/yandex-bearer-s3.mjs';
import { createMediaApi } from '../services/media-api.mjs';
import { archivePhotoUrl } from '../../web/archive-photo-loader.js';

const endpoint = 'https://storage.yandexcloud.net';
const env = { FAM_RU_S3_ENDPOINT:endpoint, FAM_RU_S3_BUCKET:'synthetic-private',
  FAM_RU_S3_REGION:'ru-central1', FAM_RU_S3_YANDEX_METADATA:'1' };
test('Yandex workload identity signs S3 requests with a bearer token without static keys', async () => {
  const calls = [], token = 'synthetic-iam-token-'.repeat(3);
  const bytes = Buffer.from('synthetic archive bytes');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const owner = '11111111-1111-4111-8111-111111111111', id = 'a'.repeat(20) + '-' + hash + '.png';
  let metadataCalls = 0;
  const store = createS3PendingImageStore(env, {
    metadataFetch:async (url, opts) => {
      metadataCalls++; assert.match(url, /^http:\/\/169\.254\.169\.254\//);
      assert.equal(opts.redirect, 'error');
      return Response.json({ access_token:token, expires_in:3600 });
    },
    requestHandler:{ async handle(req) {
      calls.push({ method:req.method, host:req.hostname, authorization:req.headers.authorization });
      const body = req.method === 'GET' ? bytes : Buffer.alloc(0);
      return { response:{ statusCode:200, headers:{ 'content-type':'image/png', 'content-length':String(body.length) },
        body:Readable.from([body]) } };
    } },
  });
  try {
    assert.equal(await store.checkAvailability(), true);
    assert.deepEqual(await store.getArchivedEventImage(owner, id), bytes);
    assert.equal(metadataCalls, 1);
    assert.deepEqual(calls.map(x => x.method), ['HEAD','GET']);
    assert.ok(calls.every(x => x.host === 'storage.yandexcloud.net' && x.authorization === 'Bearer ' + token));
    await assert.rejects(() => store.createArchivedEventImageUrl(owner, id), /presigned_urls_unavailable/);
  } finally { store.close(); }
});

test('metadata mode rejects mixed credentials, alternate endpoints and missing identity', async () => {
  assert.throws(() => createS3PendingImageStore({ ...env, FAM_RU_S3_ACCESS_KEY_ID:'x' }));
  assert.throws(() => createYandexBearerS3Client({ endpoint:'https://example.org', region:'ru-central1' }));
  const store = createS3PendingImageStore(env, { metadataFetch:async () => new Response(null, { status:503 }),
    requestHandler:{ async handle() { throw Error('unexpected network'); } } });
  try { assert.equal(await store.checkAvailability(), false); } finally { store.close(); }
});

test('archive proxy binds binary delivery to the authenticated owner and exact image path', async () => {
  const owner = '11111111-1111-4111-8111-111111111111', id = 'a'.repeat(20) + '-' + 'b'.repeat(64) + '.png';
  const path = '/api/v1/me/archived-event-images/' + id, bytes = Buffer.from('synthetic');
  const calls = [];
  const api = createMediaApi({ authenticate:async () => ({ subject:'test' }),
    resolveActor:async () => ({ id:owner }), pendingImages:{ archiveViaAuthenticatedProxy:true,
      getArchivedEventImage:async (...args) => { calls.push(args); return bytes; } } });
  const result = await api({ method:'GET', url:path });
  assert.equal(archivePhotoUrl(result.body, id), path + '?content=1');
  assert.equal(archivePhotoUrl(result.body, 'different'), null);
  const image = await api({ method:'GET', url:path + '?content=1' });
  assert.deepEqual(image.body, bytes); assert.equal(image.headers['content-type'], 'image/png');
  assert.deepEqual(calls, [[owner,id]]);
  assert.equal((await api({ method:'GET', url:path + '?content=1&owner=other' })).status, 400);
  const guest = createMediaApi({ authenticate:async () => null, resolveActor:async () => ({ id:owner }),
    pendingImages:{ archiveViaAuthenticatedProxy:true } });
  assert.equal((await guest({ method:'GET', url:path + '?content=1' })).status, 401);
});

test('private image upload and read use workload identity for every S3 operation', async () => {
  const { default:sharp } = await import('sharp');
  const source = await sharp({ create:{ width:8, height:8, channels:3, background:'#547891' } }).png().toBuffer();
  const objects = new Map(), methods = [];
  const store = createS3PendingImageStore(env, {
    metadataFetch:async () => Response.json({ access_token:'synthetic-token-'.repeat(3), expires_in:3600 }),
    requestHandler:{ async handle(req) {
      assert.match(req.headers.authorization, /^Bearer synthetic-token-/);
      methods.push(req.method);
      if (req.method === 'PUT') {
        const chunks = [];
        if (Buffer.isBuffer(req.body) || req.body instanceof Uint8Array) chunks.push(Buffer.from(req.body));
        else for await (const chunk of req.body) chunks.push(Buffer.from(chunk));
        objects.set(req.path, Buffer.concat(chunks));
      }
      const body = req.method === 'GET' ? objects.get(req.path) : Buffer.alloc(0);
      assert.ok(body);
      return { response:{ statusCode:200, headers:{ 'content-type':'image/webp',
        'content-length':String(body.length), etag:'"synthetic"' }, body:Readable.from([body]) } };
    } },
  });
  try {
    const owner = '11111111-1111-4111-8111-111111111111';
    let registered;
    const image = await store.put({ userId:owner, bytes:source, contentType:'image/png',
      beforeWrite:async key => { registered = key; } });
    assert.equal(image.key, registered);
    const read = await store.get(image.key);
    assert.equal(createHash('sha256').update(read).digest('hex'), image.sha256);
    assert.deepEqual(methods, ['PUT','GET']);
  } finally { store.close(); }
});
