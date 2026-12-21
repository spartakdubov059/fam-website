import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createLegacyStorageObjectReader } from './legacy-storage-object-reader.mjs';

const owner = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const config = { sourceOrigin: 'https://storage.example.invalid', apiKey: 'sb_publishable_synthetic123456',
  bearerToken: 'synthetic.jwt_signature.signature' };
const ref = { bucket: 'event-images', key: owner + '/event/photo.png', userId: owner };
const response = (bytes, headers = {}) => new Response(bytes, { headers: { 'content-type': 'image/png', ...headers } });

test('reads only an explicitly scoped object without redirects or ambient credentials', async () => {
  const calls = [];
  const read = createLegacyStorageObjectReader({ ...config, fetchImpl: async (url, options) => {
    calls.push({ url, options }); return response(Buffer.from('synthetic image'));
  } });
  const result = await read(ref);
  assert.equal(result.bytes.toString(), 'synthetic image');
  assert.equal(result.contentType, 'image/png');
  assert.equal(calls[0].url, config.sourceOrigin + '/storage/v1/object/authenticated/event-images/' + ref.key);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.headers.authorization, 'Bearer ' + config.bearerToken);
  assert.equal(calls[0].options.headers.apikey, config.apiKey);
  await read({ bucket: 'listings-images', key: 'listing_' + owner + '_' + id + '.png', userId: owner });
  assert.equal(calls.length, 2);
});

test('rejects invalid scope before contacting storage', async () => {
  let calls = 0;
  const read = createLegacyStorageObjectReader({ ...config, fetchImpl: async () => { calls++; return response('x'); } });
  for (const input of [
    { ...ref, userId: id }, { ...ref, bucket: 'other' }, { ...ref, key: owner + '/../photo.png' },
    { ...ref, key: owner + '/%2e%2e/photo.png' }, { ...ref, key: owner + '/photo.svg' },
    { bucket: 'listings-images', key: 'listing_' + id + '_' + owner + '.png', userId: owner },
  ]) await assert.rejects(read(input), /LEGACY_STORAGE_READ_FAILED/);
  assert.equal(calls, 0);
  assert.throws(() => createLegacyStorageObjectReader({ ...config, sourceOrigin: 'http://example.invalid' }), /CONFIGURATION/);
  assert.throws(() => createLegacyStorageObjectReader({ ...config, bearerToken: '' }), /CONFIGURATION/);
  assert.throws(() => createLegacyStorageObjectReader({ ...config, bearerToken: config.apiKey }), /CONFIGURATION/);
  assert.throws(() => createLegacyStorageObjectReader({ ...config, apiKey: '' }), /CONFIGURATION/);
});

test('rejects failed, redirected, oversized, mismatched and truncated responses', async () => {
  for (const make of [
    () => new Response('denied', { status: 403 }),
    () => response('x', { 'content-type': 'image/jpeg' }),
    () => response('x', { 'content-length': '16777217' }),
    () => response('x', { 'content-length': '2' }),
    () => response(Buffer.alloc(16 * 1024 * 1024 + 1)),
    () => ({ ok: true, redirected: true, body: {}, headers: new Headers({ 'content-type': 'image/png' }) }),
  ]) {
    const read = createLegacyStorageObjectReader({ ...config, fetchImpl: async () => make() });
    await assert.rejects(read(ref), /LEGACY_STORAGE_READ_FAILED/);
  }
});

test('reads a synthetic HTTP response through the authenticated storage adapter', async () => {
  const server = createServer((request, response) => {
    assert.equal(request.url, '/storage/v1/object/authenticated/event-images/' + ref.key);
    assert.equal(request.headers.apikey, config.apiKey);
    assert.equal(request.headers.authorization, 'Bearer ' + config.bearerToken);
    response.writeHead(200, { 'content-type': 'image/png' });
    response.write(Buffer.from('synthetic '));
    response.end(Buffer.from('image'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const read = createLegacyStorageObjectReader({ ...config, fetchImpl: (url, options) => {
      assert.equal(new URL(url).origin, config.sourceOrigin);
      return fetch('http://127.0.0.1:' + server.address().port + new URL(url).pathname, options);
    } });
    assert.equal((await read(ref)).bytes.toString(), 'synthetic image');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
