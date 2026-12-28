import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createSyntheticPreview } from './server.mjs';
const sharp = createRequire(new URL('../../app/backend/package.json', import.meta.url))('sharp');

test('confirmed synthetic account deletion revokes sessions and preserves other accounts', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  function call(path, { method = 'GET', cookie = '', body, form = false, type } = {}) {
    const bytes = body === undefined ? undefined : Buffer.isBuffer(body) ? body : form ? body : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
        host: new URL(origin).host, authorization, origin, cookie,
        ...(bytes !== undefined ? { 'content-type': type || (form ? 'application/x-www-form-urlencoded' : 'application/json'),
          'content-length': Buffer.byteLength(bytes) } : {}),
      } }, res => {
        const chunks = []; res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString(); let data;
          try { data = JSON.parse(text); } catch { data = text; }
          resolve({ status: res.statusCode, data, cookies: res.headers['set-cookie'] || [] });
        });
      });
      req.on('error', reject); req.end(bytes);
    });
  }
  async function login(account) {
    const result = await call('/preview/login', { method: 'POST', body: 'account=' + account, form: true });
    assert.equal(result.status, 303); return result.cookies[0].split(';')[0];
  }
  try {
    let student = await login('student');
    const second = await login('second'), admin = await login('admin');
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#4682b4' } }).png().toBuffer();
    const upload = await call('/api/v1/media/pending', { method: 'POST', cookie: student, body: png, type: 'image/png' });
    assert.equal(upload.status, 201);
    const listing = await call('/api/v1/listings', { method: 'POST', cookie: student,
      body: { title: 'Тестовый сборник', description: 'Вымышленный сборник задач', category: 'Учёба', image_key: upload.data.image.key } });
    assert.equal(listing.status, 201);
    const path = '/api/v1/listings/' + listing.data.id;
    assert.equal((await call(path + '/photo', { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 200);
    assert.equal((await call(path + '/moderation', { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 200);
    assert.equal((await call(path + '/favorite', { method: 'PUT', cookie: second })).status, 200);
    const id = (await call('/api/v1/me', { cookie: student })).data.profile.id;
    const input = { expected_account_id: id, confirmation: 'УДАЛИТЬ МОЙ АККАУНТ' };
    const remove = (cookie, body) => call('/api/v1/me/account', { method: 'DELETE', cookie, body });
    const unconfirmed = await remove(student, input);
    assert.equal(unconfirmed.data.error, 'fresh_authentication_required', JSON.stringify(unconfirmed));
    assert.equal((await call('/api/v1/me/step-up/email', { method: 'POST', cookie: student, body: { action: 'send' } })).status, 200);
    const code = (await call('/preview/step-up-mail', { cookie: student })).data.match(/\d{6}/)[0];
    const verified = await call('/api/v1/me/step-up/email', { method: 'POST', cookie: student, body: { action: 'verify', code } });
    assert.equal(verified.status, 200);
    student += '; ' + verified.cookies[0].split(';')[0];
    assert.equal((await remove(student, { ...input, confirmation: 'нет' })).status, 400);
    assert.equal((await remove(student, { ...input, expected_account_id: '22222222-2222-4222-8222-222222222222' })).status, 409);
    assert.equal((await remove(student, input)).data.deleted, true);
    assert.equal((await call('/api/v1/me', { cookie: student })).status, 401);
    assert.equal((await call('/api/v1/me', { cookie: second })).status, 200);
    assert.equal((await call('/api/v1/me', { cookie: admin })).status, 200);
    assert.equal((await call('/api/v1/listings', { cookie: second })).data.listings.length, 0);
    assert.deepEqual((await call('/api/v1/favorites', { cookie: second })).data.favorite_ids, []);
    const retry = await call('/preview/login', { method: 'POST', body: 'account=student', form: true });
    assert.equal(retry.status, 400);
    const adminId = (await call('/api/v1/me', { cookie: admin })).data.profile.id;
    assert.equal((await call('/api/v1/me/step-up/email', { method: 'POST', cookie: admin, body: { action: 'send' } })).status, 200);
    const adminCode = (await call('/preview/step-up-mail', { cookie: admin })).data.match(/\d{6}/)[0];
    const adminProof = await call('/api/v1/me/step-up/email', { method: 'POST', cookie: admin,
      body: { action: 'verify', code: adminCode } });
    const confirmedAdmin = admin + '; ' + adminProof.cookies[0].split(';')[0];
    const lastAdmin = await remove(confirmedAdmin, { expected_account_id: adminId, confirmation: input.confirmation });
    assert.equal(lastAdmin.data.error, 'last_school_admin');
    assert.equal((await call('/api/v1/me', { cookie: admin })).status, 200);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
