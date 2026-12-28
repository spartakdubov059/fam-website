// Test-only HTTP wiring. The synthetic identity header is never used by the app.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../../app/backend/server.mjs';
import { createListingsApi } from '../../app/backend/services/listings-api.mjs';
import { createMediaApi } from '../../app/backend/services/media-api.mjs';
import { createPreviewRepository } from './repository.mjs';

export async function rehearseS3HttpMedia(store, png) {
  const repository = createPreviewRepository();
  repository.profiles.set('foreign', { id: randomUUID(), role: 'student', active: true, school_id: 'synthetic-other' });
  const authenticate = req => repository.profiles.has(req.headers['x-synthetic-account'])
    ? { subject: req.headers['x-synthetic-account'] } : null;
  const resolveActor = identity => repository.profiles.get(identity?.subject) || null;
  const listings = createListingsApi({ authenticate, resolveActor, repository, pendingImages: store });
  const server = createServer({ listingsApi: req => listings(req, { token: { access_token: 'synthetic-only' } }),
    mediaApi: createMediaApi({ authenticate, resolveActor, repository, pendingImages: store }) });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function call(path, account, { method = 'GET', body, type = 'application/json' } = {}) {
    const response = await fetch(base + path, { method, redirect: 'error', headers: {
      ...(account ? { 'x-synthetic-account': account } : {}), ...(body !== undefined ? { 'content-type': type } : {}),
    }, ...(body !== undefined ? { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) } : {}) });
    const bytes = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, bytes };
  }
  try {
    const upload = await call('/api/v1/media/pending', 'student', { method: 'POST', body: png, type: 'image/png' });
    assert.equal(upload.status, 201, upload.bytes.toString());
    const imageKey = JSON.parse(upload.bytes).image.key;
    const listing = await call('/api/v1/listings', 'student', { method: 'POST',
      body: { title: 'Тестовая книга', description: 'Синтетическое объявление', category: 'Учёба', image_key: imageKey } });
    assert.equal(listing.status, 201, listing.bytes.toString());
    const path = '/api/v1/listings/' + JSON.parse(listing.bytes).id;
    assert.equal((await call(path + '/photo', 'second')).status, 403);
    assert.equal((await call(path + '/photo', 'foreign')).status, 403);
    const review = await call(path + '/photo', 'admin');
    assert.equal(review.status, 200);
    assert.equal((await call(path + '/photo', 'student', { method: 'PATCH', body: { decision: 'approve' } })).status, 403);
    assert.equal((await call(path + '/photo', 'admin', { method: 'PATCH', body: { decision: 'approve' } })).status, 200);
    assert.equal((await call(path + '/photo', 'second')).status, 404);
    assert.equal((await call(path + '/moderation', 'admin', { method: 'PATCH', body: { decision: 'approve' } })).status, 200);
    const visible = await call(path + '/photo', 'second');
    assert.equal(visible.status, 200);
    assert.equal(visible.headers.get('content-type'), 'image/webp');
    assert.match(visible.headers.get('cache-control') || '', /no-store/);
    assert.deepEqual(visible.bytes, review.bytes);
    assert.equal((await call(path + '/photo', 'foreign')).status, 404);
    assert.equal((await call(path + '/photo')).status, 404);
  } finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}
