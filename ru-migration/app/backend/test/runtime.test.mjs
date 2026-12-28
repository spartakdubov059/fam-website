import test from 'node:test';
import assert from 'node:assert/strict';
import { checkYdbReadiness, createRuntime, createYdbReadinessProbe, createMediaReadinessProbe, createSchemaReadinessProbe, getAuthConfiguration, getRuntimeReadiness, initializeYdbDriver } from '../runtime.mjs';

test('YDB startup closes failed drivers and leaves successful drivers open', async () => {
  let closed = 0;
  await initializeYdbDriver({ ready: async signal => assert.equal(signal.aborted, false), close: () => closed++ });
  assert.equal(closed, 0);
  await assert.rejects(initializeYdbDriver({ ready: async () => { throw Error('discovery failed'); }, close: () => closed++ }), /discovery failed/);
  assert.equal(closed, 1);
});

test('YDB startup aborts a stalled discovery and closes its driver', async () => {
  let closed = false;
  const driver = { ready: signal => new Promise((resolve, reject) => {
    const keepAlive = setTimeout(() => reject(Error('abort was not delivered')), 1000);
    signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(signal.reason); }, { once: true });
  }), close: () => { closed = true; } };
  await assert.rejects(initializeYdbDriver(driver, { timeoutMs: 20 }), { name: 'TimeoutError' });
  assert.equal(closed, true);
});

test('auth configuration accepts exactly one complete supported mode', () => {
  assert.deepEqual(getAuthConfiguration({
    FAM_RU_YANDEX_CLIENT_ID: 'client', FAM_RU_YANDEX_REDIRECT_URI: 'https://fam.example/auth',
    FAM_RU_SESSION_SECRET: 'secret',
  }), { valid: true, yandexConfigured: true, oidcConfigured: false });
  assert.deepEqual(getAuthConfiguration({
    FAM_RU_AUTH_ISSUER: 'https://issuer.example', FAM_RU_AUTH_AUDIENCE: 'fam',
    FAM_RU_AUTH_JWKS_URL: 'https://issuer.example/keys',
  }), { valid: true, yandexConfigured: false, oidcConfigured: true });
});

test('auth configuration rejects mixed and partially configured modes', () => {
  assert.deepEqual(getAuthConfiguration({
    FAM_RU_YANDEX_CLIENT_ID: 'client', FAM_RU_YANDEX_REDIRECT_URI: 'https://fam.example/auth',
    FAM_RU_SESSION_SECRET: 'secret', FAM_RU_AUTH_ISSUER: 'https://issuer.example',
  }), { valid: false, reason: 'conflicting_auth_modes' });
  assert.deepEqual(getAuthConfiguration({ FAM_RU_AUTH_ISSUER: 'https://issuer.example' }), {
    valid: false, reason: 'incomplete_auth_configuration',
  });
  assert.deepEqual(getAuthConfiguration({ FAM_RU_YANDEX_CLIENT_ID: 'client' }), {
    valid: false, reason: 'incomplete_auth_configuration',
  });
});

test('runtime refuses mixed or incomplete auth before connecting to YDB', async () => {
  const databaseOnly = { FAM_RU_DATABASE_URL: 'grpcs://ydb.example/database' };
  assert.equal(await createRuntime({ ...databaseOnly,
    FAM_RU_YANDEX_CLIENT_ID: 'client', FAM_RU_YANDEX_REDIRECT_URI: 'https://fam.example/auth/yandex/callback',
    FAM_RU_SESSION_SECRET: 'x'.repeat(32), FAM_RU_AUTH_ISSUER: 'https://issuer.example',
  }), null);
  assert.equal(await createRuntime({ ...databaseOnly, FAM_RU_AUTH_ISSUER: 'https://issuer.example' }), null);
  assert.equal(await createRuntime({ ...databaseOnly, FAM_RU_YANDEX_CLIENT_ID: 'client' }), null);
});

test('runtime readiness requires auth, YDB and object storage for the complete Russian copy', () => {
  assert.deepEqual(getRuntimeReadiness({
    yandexConfigured: false,
    oidcConfigured: true,
    databaseReady: true,
    schemaReady: true,
    mediaConfigured: true,
    mediaReady: true,
  }), {
    mode: 'isolated-copy',
    ready: true,
    services: { auth: true, database: true, schema: true, objectStorage: true },
    message: 'Russian backend, database, and object storage are configured with OIDC bearer authentication.',
  });
});

test('runtime readiness fails closed when object storage is missing', () => {
  const readiness = getRuntimeReadiness({ yandexConfigured: true, oidcConfigured: false,
    databaseReady: true, schemaReady: true, mediaConfigured: false });
  assert.equal(readiness.ready, false);
  assert.deepEqual(readiness.services, { auth: true, database: true, schema: true, objectStorage: false, emailVerification: false });
  assert.equal(readiness.message, 'Russian object storage is not configured.');
});

test('runtime readiness remains false when neither supported auth mode is configured', () => {
  const readiness = getRuntimeReadiness({
    yandexConfigured: false,
    oidcConfigured: false,
    databaseReady: true,
    schemaReady: true,
    mediaConfigured: false,
  });
  assert.equal(readiness.ready, false);
  assert.equal(readiness.services.auth, false);
  assert.equal(readiness.message, 'Yandex ID web authentication or OIDC bearer authentication is not configured.');
});

test('runtime readiness is false when YDB is unavailable', () => {
  const readiness = getRuntimeReadiness({ yandexConfigured: true, oidcConfigured: false,
    databaseReady: false, schemaReady: false, mediaConfigured: true, mediaReady: true });
  assert.equal(readiness.ready, false);
  assert.deepEqual(readiness.services, { auth: true, database: false, schema: false, objectStorage: true, emailVerification: false });
  assert.equal(readiness.message, 'Russian backend database is not ready.');
});

test('Yandex web onboarding cannot be ready without configured email delivery', () => {
  const config = { yandexConfigured: true, databaseReady: true, schemaReady: true,
    mediaConfigured: true, mediaReady: true };
  const missing = getRuntimeReadiness(config);
  assert.equal(missing.ready, false);
  assert.equal(missing.services.emailVerification, false);
  assert.match(missing.message, /Email verification delivery/);
  const configured = getRuntimeReadiness({ ...config, emailConfigured: true });
  assert.equal(configured.ready, true);
  assert.equal(configured.services.emailVerification, true);
});

test('a reachable database without a verified schema is not ready', () => {
  const state = getRuntimeReadiness({ yandexConfigured: true, databaseReady: true,
    mediaConfigured: true, mediaReady: true });
  assert.equal(state.ready, false);
  assert.equal(state.services.database, true);
  assert.equal(state.services.schema, false);
  assert.equal(state.message, 'Russian database schema is incomplete or unavailable.');
});

test('schema readiness coalesces probes, fails closed and retries after a failure', async () => {
  let time = 10_000, calls = 0, release;
  const probe = createSchemaReadinessProbe(() => {
    calls++;
    return new Promise(resolve => { release = resolve; });
  }, { cacheMs: 60_000, now: () => time });
  const first = probe(), second = probe();
  assert.equal(calls, 1);
  release({ ok: true, content_read: false, write_permissions_checked: false, tables_checked: 45 });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  time += 60_000;
  const failed = probe(); release({ ok: true, content_read: true, tables_checked: 45 });
  assert.equal(await failed, false);
  assert.equal(await probe(), false);
  assert.equal(calls, 2);
  time += 5000;
  const retry = probe(); release({ ok: true, content_read: false, write_permissions_checked: false, tables_checked: 45 });
  assert.equal(await retry, true);
  assert.equal(calls, 3);
  assert.equal(await createSchemaReadinessProbe(async () => { throw Error('missing table'); })(), false);
});

test('YDB readiness executes a minimal query and fails closed on query errors', async () => {
  let queryText = '';
  const sql = async (parts) => { queryText = parts.join('?'); return [[{ ready: 1 }]]; };
  assert.equal(await checkYdbReadiness(sql), true);
  assert.equal(queryText, 'SELECT 1 AS ready;');
  assert.equal(await checkYdbReadiness(async () => { throw new Error('database unavailable'); }), false);
  assert.equal(await checkYdbReadiness(null), false);
});

test('YDB readiness coalesces simultaneous checks and caches results briefly', async () => {
  let time = 10_000;
  let calls = 0;
  let release;
  const sql = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const probe = createYdbReadinessProbe(sql, { cacheMs: 5000, now: () => time });
  const first = probe();
  const concurrent = probe();
  assert.equal(calls, 1);
  release([[{ ready: 1 }]]);
  assert.deepEqual(await Promise.all([first, concurrent]), [true, true]);
  assert.equal(await probe(), true);
  assert.equal(calls, 1);
  time += 5000;
  const refreshed = probe();
  assert.equal(calls, 2);
  release([[{ ready: 1 }]]);
  assert.equal(await refreshed, true);
});

test('configured storage must respond before readiness becomes true', () => {
  const state = getRuntimeReadiness({ yandexConfigured: true, databaseReady: true, schemaReady: true, mediaConfigured: true });
  assert.equal(state.ready, false);
  assert.equal(state.services.objectStorage, false);
  assert.equal(state.message, 'Russian object storage is unavailable.');
});

test('media probe coalesces checks, caches failures and retries after expiry', async () => {
  let time = 10_000, calls = 0, finish;
  const store = { checkAvailability() { calls++; return new Promise(resolve => { finish = resolve; }); } };
  const probe = createMediaReadinessProbe(store, { cacheMs: 1000, now: () => time });
  const a = probe(), b = probe();
  assert.equal(calls, 1);
  finish(false);
  assert.deepEqual(await Promise.all([a, b]), [false, false]);
  assert.equal(await probe(), false);
  time += 1000;
  const c = probe();
  finish(true);
  assert.equal(await c, true);
  assert.equal(calls, 2);
  assert.equal(await createMediaReadinessProbe(null)(), false);
  assert.equal(await createMediaReadinessProbe({ checkAvailability() { throw Error('unavailable'); } })(), false);
});
