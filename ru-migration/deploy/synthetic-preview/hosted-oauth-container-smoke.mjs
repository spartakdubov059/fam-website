// Exercise the packaged opt-in entry point without contacting Yandex.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request, createServer } from 'node:http';
import { once } from 'node:events';

const reservation = createServer().listen(0, '127.0.0.1');
await once(reservation, 'listening');
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const token = randomBytes(32).toString('base64url');
const child = spawn(process.execPath, ['deploy/synthetic-preview/start-hosted-yandex-probe.mjs'], {
  env: { PATH: process.env.PATH, PORT: String(port), FAM_RU_HOSTED_OAUTH_PROBE: '1',
    FAM_RU_PREVIEW_TRUST_TLS_PROXY: '1', FAM_RU_PROBE_ORIGIN: 'https://preview.invalid',
    FAM_RU_YANDEX_CLIENT_ID: 'synthetic-client', FAM_RU_PREVIEW_ACCESS_TOKEN: token },
  stdio: 'ignore',
});
const exited = once(child, 'exit');
function get(authorized) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: '/auth/yandex/start',
      headers: { host: 'preview.invalid', ...(authorized
        ? { authorization: 'Basic ' + Buffer.from('demo:' + token).toString('base64') } : {}) } }, res => {
      res.resume(); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.setTimeout(3000, () => req.destroy(Error('REQUEST_TIMEOUT')));
    req.on('error', reject); req.end();
  });
}
try {
  let gate;
  for (let i = 0; i < 50; i++) {
    try { gate = await get(false); break; }
    catch (error) {
      if (error.code !== 'ECONNREFUSED' || child.exitCode !== null) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.equal(gate?.status, 401);
  const start = await get(true);
  assert.equal(start.status, 302);
  const location = new URL(start.headers.location);
  assert.equal(location.origin, 'https://oauth.yandex.ru');
  assert.equal(location.searchParams.get('redirect_uri'), 'https://preview.invalid/auth/yandex/callback');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  assert.match(start.headers['set-cookie'][0], /__Host-.*Secure/);
  console.log('PACKAGED_HOSTED_OAUTH_PROBE_PASS');
} finally {
  if (child.exitCode === null) child.kill();
  await exited;
}
