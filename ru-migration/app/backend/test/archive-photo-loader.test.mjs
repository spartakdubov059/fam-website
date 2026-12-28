import test from 'node:test';
import assert from 'node:assert/strict';
import { archivePhotoUrl, mountArchivePhotos } from '../../web/archive-photo-loader.js';

const id = 'a'.repeat(20) + '-' + 'b'.repeat(64) + '.png';
const signed = { ok: true, expires_in_seconds: 60, url: 'https://storage.yandexcloud.net/private/photo?signature=test' };
const local = { ok: true, expires_in_seconds: 60, url: '/api/v1/me/archived-event-images/' + id + '?content=1' };
const tick = () => new Promise(resolve => setImmediate(resolve));

test('only accepts the exact authenticated same-origin image path', () => {
  assert.equal(archivePhotoUrl(local, id), local.url);
  assert.equal(archivePhotoUrl(local, 'other'), null);
  assert.equal(archivePhotoUrl(signed, id), null);
  for (const url of ['http://storage.yandexcloud.net/a', 'https://storage.yandexcloud.net.evil.example/a',
    'https://user@storage.yandexcloud.net/a', 'https://storage.yandexcloud.net:8443/a',
    'https://storage.yandexcloud.net/a#fragment', 'not a URL']) {
    assert.equal(archivePhotoUrl({ ...signed, url }), null);
  }
  assert.equal(archivePhotoUrl({ ...signed, expires_in_seconds: 3600 }), null);
});

test('requests a fresh link only when visible, retries expiry once and cancels on disposal', async () => {
  let observer, calls = 0, signal, errors = 0;
  class Observer {
    constructor(callback) { this.callback = callback; observer = this; }
    observe(image) { this.image = image; }
    unobserve() {}
    disconnect() { this.disconnected = true; }
  }
  const image = { addEventListener(name, callback) { this[name] = callback; } };
  const dispose = mountArchivePhotos({ items: [{ id }], gallery: { append() {} },
    document: { createElement: () => image }, Observer,
    fetchImpl: async (path, options) => {
      assert.equal(path, '/api/v1/me/archived-event-images/' + id);
      signal = options.signal; calls++;
      return { ok: true, json: async () => local };
    }, onError: () => errors++ });
  assert.equal(calls, 0);
  observer.callback([{ target: image, isIntersecting: true }]);
  await tick();
  assert.equal(calls, 1); assert.equal(image.src, local.url);
  image.error(); await tick();
  assert.equal(calls, 2);
  image.error(); await tick();
  assert.equal(calls, 2); assert.equal(errors, 1);
  dispose();
  assert.equal(signal.aborted, true); assert.equal(observer.disconnected, true);
});

test('a late response cannot attach a signed URL after disposal', async () => {
  let complete;
  const image = { addEventListener() {} };
  const dispose = mountArchivePhotos({ items: [{ id }], gallery: { append() {} },
    document: { createElement: () => image }, Observer: null,
    fetchImpl: () => new Promise(resolve => { complete = resolve; }) });
  dispose();
  complete({ ok: true, json: async () => signed });
  await tick();
  assert.equal(image.src, undefined);
});
