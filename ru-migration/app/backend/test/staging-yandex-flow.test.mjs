import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createStagingServer } from '../staging-server.mjs';
import { createYandexIdAuth } from '../auth/yandex-id.mjs';
import { createRequestHandler } from '../server.mjs';

test('staging gate and Yandex handler complete a synthetic OAuth round trip', async () => {
  const origin = 'https://stage.example.test', accessToken = 'a'.repeat(43);
  const sessions = new Map(), calls = [];
  const auth = createYandexIdAuth({
    clientId: 'synthetic-client', redirectUri: origin + '/auth/yandex/callback',
    sessionSecret: 'b'.repeat(43),
    sessionStore: {
      async register(session) { sessions.set(session.sid, session); return true; },
      async isActive({ sid, issuer, subject }) {
        const session = sessions.get(sid);
        return Boolean(session && session.issuer === issuer && session.subject === subject);
      },
      async revoke(sid) { sessions.delete(sid); return true; },
    },
    fetchImpl: async (url, options) => {
      calls.push(String(url));
      if (String(url) === 'https://oauth.yandex.ru/token') {
        assert.ok(options.body.get('code_verifier'));
        assert.equal(options.body.get('redirect_uri'), origin + '/auth/yandex/callback');
        return { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) };
      }
      assert.equal(String(url), 'https://login.yandex.ru/info?format=json');
      return { ok: true, json: async () => ({ id: '123456789', client_id: 'synthetic-client' }) };
    },
  });
  const app = createRequestHandler({ authApi: auth.handle });
  const server = createStagingServer({ origin, accessToken, handler: app });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const basic = 'Basic ' + Buffer.from('demo:' + accessToken).toString('base64');
  const call = (path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, path, method,
      headers: { host: 'stage.example.test', authorization: basic, ...headers } }, res => {
      res.resume(); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject); req.end();
  });
  const crossNavigation = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  try {
    const start = await call('/auth/yandex/start');
    assert.equal(start.status, 302);
    const authorize = new URL(start.headers.location);
    assert.equal(authorize.origin, 'https://oauth.yandex.ru');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    const stateCookie = start.headers['set-cookie'][0].split(';')[0];
    const query = new URLSearchParams({ state: authorize.searchParams.get('state'), code: 'synthetic-code' });
    const callback = await call('/auth/yandex/callback?' + query, { ...crossNavigation, cookie: stateCookie });
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.location, '/');
    const sessionCookie = callback.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session=')).split(';')[0];
    const identity = await auth.authenticate({ method: 'GET', headers: { cookie: sessionCookie } });
    assert.equal(identity.subject, '123456789');
    assert.equal(sessions.size, 1);
    assert.equal((await call('/', { ...crossNavigation, cookie: sessionCookie })).status, 200);
    assert.equal((await call('/api/v1/listings', { ...crossNavigation })).status, 403);
    assert.equal((await call('/auth/yandex/logout', { origin: 'https://other.test', cookie: sessionCookie }, 'POST')).status, 403);
    assert.equal((await call('/auth/yandex/logout', { origin, cookie: sessionCookie }, 'POST')).status, 204);
    assert.equal(sessions.size, 0);
    assert.deepEqual(calls, ['https://oauth.yandex.ru/token', 'https://login.yandex.ru/info?format=json']);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
