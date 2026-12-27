import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createYandexIdAuth } from '../app/backend/auth/yandex-id.mjs';
import { createYdbSessionStore } from '../app/backend/auth/ydb-session-store.mjs';

const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT || 'grpc://127.0.0.1:2136/local';
if (!['grpc://127.0.0.1:2136/local', 'grpc://127.0.0.1:2236/local'].includes(endpoint))
  throw Error('Disposable loopback YDB required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
try {
  await driver.ready();
  const sql = query(driver);
  const auth = createYandexIdAuth({ clientId: 'synthetic-client',
    redirectUri: 'https://synthetic.example/auth/yandex/callback',
    sessionSecret: 'synthetic-session-secret-at-least-32-bytes',
    sessionStore: createYdbSessionStore(sql),
    fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) }
      : { ok: true, json: async () => ({ id: '123456789', client_id: 'synthetic-client' }) } });
  async function login() {
    const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
    const state = new URL(start.headers.location).searchParams.get('state');
    const result = await auth.handle({ method: 'GET', url: '/auth/yandex/callback?' + new URLSearchParams({ state, code: 'synthetic' }),
      headers: { cookie: start.headers['set-cookie'].split(';', 1)[0] } });
    return result.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session=')).split(';', 1)[0];
  }
  const first = await login(), second = await login();
  const identity = cookie => auth.authenticate({ method: 'GET', headers: { cookie } });
  assert.ok(await identity(first));
  assert.ok(await identity(second));
  assert.equal((await auth.handle({ method: 'POST', url: '/auth/yandex/logout',
    headers: { cookie: first, origin: 'https://synthetic.example' } })).status, 204);
  assert.equal(await identity(first), null, 'copied cookie must be rejected');
  assert.ok(await identity(second), 'another device remains signed in');
  console.log('YDB_SESSION_REVOCATION_PASS');
} finally { await driver.close(); }
