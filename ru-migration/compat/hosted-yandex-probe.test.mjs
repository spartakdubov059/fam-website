import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createHostedYandexProbe } from '../deploy/synthetic-preview/yandex-id-probe.mjs';

const config = { clientId: 'test-client', origin: 'https://preview.example',
  accessToken: 'a'.repeat(43), trustedTlsProxy: true };

test('hosted OAuth probe requires HTTPS, explicit proxy and strong access gate', () => {
  for (const change of [{ origin: 'http://preview.example' }, { origin: 'https://preview.example/path' },
    { trustedTlsProxy: false }, { accessToken: '' }, { clientId: '' }])
    assert.throws(() => createHostedYandexProbe({ ...config, ...change }));
});

test('hosted probe gates OAuth and verifies callback without linking platform accounts', async () => {
  let calls = 0;
  const { server } = createHostedYandexProbe({ ...config, fetchImpl: async url => {
    calls++;
    return { ok: true, json: async () => url.endsWith('/token')
      ? { token_type: 'bearer', access_token: 'synthetic-token' }
      : { id: '12345', client_id: config.clientId } };
  } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const headers = { host: 'preview.example',
    authorization: 'Basic ' + Buffer.from('demo:' + config.accessToken).toString('base64') };
  const send = (path, extra = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = request(base + path, { method, headers: { ...headers, ...extra } }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: {
        get: key => key === 'set-cookie' ? (res.headers[key] || []).join('; ') : res.headers[key], getSetCookie: () => res.headers['set-cookie'] || []
      }, text: async () => body }));
    });
    req.on('error', reject); req.end();
  });
  const get = (path, extra = {}) => send(path, extra);
  try {
    assert.equal((await get('/auth/yandex/start', { authorization: '' })).status, 401);
    assert.equal((await get('/auth/yandex/start', { host: 'other.example' })).status, 403);
    const start = await get('/auth/yandex/start');
    assert.equal(start.status, 302);
    assert.match(start.headers.get('set-cookie'), /__Host-.*Secure/);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    const cookie = start.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
    const bad = await get('/auth/yandex/callback?state=wrong&code=x', { cookie, 'sec-fetch-site': 'cross-site' });
    assert.match(bad.headers.get('location'), /authorization_failed/);
    assert.equal(calls, 0);
    const callback = await get('/auth/yandex/callback?' + new URLSearchParams({ state, code: 'test-code' }),
      { cookie, 'sec-fetch-site': 'cross-site' });
    assert.equal(callback.status, 303); assert.equal(calls, 2);
    const session = callback.headers.getSetCookie().find(s => s.startsWith('__Host-fam_ru_session=')).split(';')[0];
    const page = await (await get('/', { cookie: session })).text();
    assert.match(page, /Вход подтверждён/); assert.doesNotMatch(page, /12345|synthetic-token/);
    const logout = await send('/auth/yandex/logout', { cookie: session, origin: config.origin }, 'POST');
    assert.equal(logout.status, 204);
    assert.match(await (await get('/', { cookie: session })).text(), /Вход не выполнен/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
