import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { stagingConfiguration, createStagingServer, verifyStagingMarker } from '../staging-server.mjs';

const marker = 'a'.repeat(32);
const env = {
  FAM_RU_STAGE_ONLY: '1', FAM_RU_STAGE_ORIGIN: 'https://stage.example.test',
  FAM_RU_STAGE_DATABASE_URL: 'grpcs://ydb.serverless.yandexcloud.net:2135/?database=/ru-central1/' + 'a'.repeat(20) + '/' + 'b'.repeat(20),
  FAM_RU_STAGE_MARKER: marker, FAM_RU_STAGE_BUCKET: 'ru-stage-' + marker,
  FAM_RU_STAGE_YANDEX_CLIENT_ID: 'c'.repeat(32), FAM_RU_STAGE_ACCESS_TOKEN: 'a'.repeat(43),
  FAM_RU_STAGE_SESSION_SECRET: 'b'.repeat(43), FAM_RU_STAGE_SAFETY_KEY: 'c'.repeat(43),
  FAM_RU_STAGE_SENDER: 'test@example.test',
  FAM_RU_LEGACY_LINK_ENABLED: '1', FAM_RU_CODER_WORKER_TOKEN: 'must-not-pass',
};

test('staging maps only dedicated settings and refuses mismatches', () => {
  const config = stagingConfiguration(env);
  assert.equal(config.runtimeEnv.FAM_RU_YANDEX_REDIRECT_URI, env.FAM_RU_STAGE_ORIGIN + '/auth/yandex/callback');
  assert.equal(config.runtimeEnv.FAM_RU_S3_BUCKET, env.FAM_RU_STAGE_BUCKET);
  assert.equal(config.runtimeEnv.FAM_RU_LEGACY_LINK_ENABLED, undefined);
  assert.equal(config.runtimeEnv.FAM_RU_CODER_WORKER_TOKEN, undefined);
  for (const patch of [
    { FAM_RU_STAGE_ONLY: '' }, { FAM_RU_STAGE_ORIGIN: 'http://stage.example.test' },
    { FAM_RU_STAGE_DATABASE_URL: 'grpc://127.0.0.1:2136/local' },
    { FAM_RU_STAGE_BUCKET: 'other-bucket' }, { FAM_RU_STAGE_MARKER: '' },
    { FAM_RU_STAGE_SESSION_SECRET: env.FAM_RU_STAGE_ACCESS_TOKEN },
  ]) assert.throws(() => stagingConfiguration({ ...env, ...patch }), /INVALID_STAGING_CONFIGURATION/);
});

test('marker must exist with the expected synthetic name', async () => {
  let values;
  const sql = async (strings, ...args) => { values = args; return [[{ name: 'Синтетический стенд' }]]; };
  await verifyStagingMarker(sql, marker);
  assert.deepEqual(values, ['synthetic-stage-' + marker]);
  await assert.rejects(verifyStagingMarker(async () => [[]], marker), /MISMATCH/);
  await assert.rejects(verifyStagingMarker(sql, 'invalid'), /INVALID/);
});

test('gate rejects wrong host, missing credentials and cross-origin writes', async () => {
  const server = createStagingServer({ origin: env.FAM_RU_STAGE_ORIGIN,
    accessToken: env.FAM_RU_STAGE_ACCESS_TOKEN, handler: (req, res) => res.end('ok') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = (headers = {}, method = 'GET', path = '/') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, method, path,
      headers: { host: 'stage.example.test', ...headers } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end();
  });
  const auth = 'Basic ' + Buffer.from('demo:' + env.FAM_RU_STAGE_ACCESS_TOKEN).toString('base64');
  try {
    assert.equal(await call(), 401);
    assert.equal(await call({ host: 'other.test', authorization: auth }), 400);
    assert.equal(await call({ authorization: auth }), 200);
    assert.equal(await call({ authorization: auth, origin: 'https://other.test' }, 'POST'), 403);
    assert.equal(await call({ authorization: auth, origin: env.FAM_RU_STAGE_ORIGIN }, 'POST'), 200);
    assert.equal(await call({ authorization: auth, 'sec-fetch-site': 'cross-site' }), 403);
    assert.equal(await call({ authorization: auth, 'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'GET', '/auth/yandex/callback'), 200);
    // Browsers can retain cross-site metadata across the OAuth 303 to home.
    assert.equal(await call({ authorization: auth, 'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'GET', '/'), 200);
    assert.equal(await call({ authorization: auth, 'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, 'GET', '/'), 403);
    assert.equal(await call({ authorization: auth }, 'GET', '/%2e%2e/private'), 400);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
