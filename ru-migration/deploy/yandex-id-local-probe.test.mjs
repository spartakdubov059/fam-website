import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { get as httpGet } from 'node:http';
import { once } from 'node:events';
import { createLocalYandexProbe } from './yandex-id-local-probe.mjs';

test('local probe exercises the real OAuth handler without exposing profile data', async () => {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const calls = [];
  const { server, origin } = createLocalYandexProbe({ clientId: 'test-client', port,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => url.endsWith('/token')
        ? { token_type: 'bearer', access_token: 'synthetic-token' }
        : { id: '12345', client_id: 'test-client', default_email: 'fiction@example.invalid' } };
    } });
  server.listen(port, '127.0.0.1'); await once(server, 'listening');
  const get = (path, headers = {}) => fetch(origin + path, { redirect: 'manual', headers });
  const pair = response => response.headers.getSetCookie().map(value => value.split(';', 1)[0]);
  try {
    assert.match(await (await get('/')).text(), /Вход не выполнен/);
    const start = await get('/auth/yandex/start');
    assert.equal(start.status, 302);
    const authorize = new URL(start.headers.get('location'));
    assert.equal(authorize.origin, 'https://oauth.yandex.ru');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const state = authorize.searchParams.get('state'), stateCookie = pair(start)[0];
    const callback = await get('/auth/yandex/callback?' + new URLSearchParams({ state, code: 'test-code' }),
      { cookie: stateCookie, 'sec-fetch-site': 'cross-site' });
    assert.equal(callback.status, 303);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].options.body.get('code_verifier'));
    const session = pair(callback).find(value => value.startsWith('fam_ru_session='));
    assert.ok(session);
    const page = await (await get('/', { cookie: session })).text();
    assert.match(page, /Вход подтверждён/);
    assert.doesNotMatch(page, /12345|fiction@example/);
    const navigation = await new Promise((resolve, reject) => {
      httpGet(origin + '/', { headers: { cookie: session, 'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, response => {
        let body = ''; response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; }); response.on('end', () => resolve(body));
      }).on('error', reject);
    });
    assert.match(navigation, /Вход подтверждён/);
    const logout = await fetch(origin + '/auth/yandex/logout', { method: 'POST',
      headers: { cookie: session, origin }, redirect: 'manual' });
    assert.equal(logout.status, 204);
    assert.match(await (await get('/', { cookie: session })).text(), /Вход не выполнен/);
    const invalid = await get('/auth/yandex/callback?state=wrong&code=test-code', { cookie: stateCookie });
    assert.match(invalid.headers.get('location'), /authorization_failed/);
    assert.equal(calls.length, 2);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('probe requires explicit test client configuration', () => {
  assert.throws(() => createLocalYandexProbe());
  assert.throws(() => createLocalYandexProbe({ clientId: 'test-client', port: 80 }));
});
