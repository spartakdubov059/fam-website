import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));

test('container runtime port and HTTPS proxy mode keep preview access protected', async () => {
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const token = randomBytes(32).toString('base64url');
  const origin = 'https://preview.example.invalid';
  const child = spawn(process.execPath, [entry], { env: {
    PATH: process.env.PATH, PORT: String(port), FAM_RU_PREVIEW_BIND: '0.0.0.0',
    FAM_RU_PREVIEW_TRUST_TLS_PROXY: '1', FAM_RU_PREVIEW_ORIGIN: origin,
    FAM_RU_PREVIEW_ACCESS_TOKEN: token,
  }, stdio: 'ignore' });
  const exited = new Promise(resolve => child.once('exit', resolve));
  const headers = { host: new URL(origin).host, authorization: 'Basic ' + Buffer.from('demo:' + token).toString('base64') };
  const call = (path, options = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method: options.method || 'GET',
      headers: options.headers || {} }, res => {
      res.resume(); res.on('end', () => resolve({ status: res.statusCode,
        headers: { get: key => res.headers[key]?.toString() } }));
    });
    req.on('error', reject); req.end(options.body);
  });
  try {
    let response;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error('preview exited before readiness');
      try { response = await call('/', { headers }); break; }
      catch { await delay(50); }
    }
    assert.equal(response?.status, 200);
    assert.match(response.headers.get('strict-transport-security'), /max-age=/);
    const login = await call('/preview/login', { method: 'POST', headers: {
      ...headers, origin, 'content-type': 'application/x-www-form-urlencoded',
    }, body: 'account=student' });
    assert.equal(login.status, 303);
    assert.match(login.headers.get('set-cookie'), /; Secure/);
    assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    const wrongOrigin = await call('/preview/login', { method: 'POST', headers: { ...headers, origin: 'https://other.invalid' }, body: 'account=student' });
    assert.equal(wrongOrigin.status, 403);
    const noAccess = await call('/', { headers: { host: new URL(origin).host } });
    assert.equal(noAccess.status, 401);
  } finally {
    if (child.exitCode === null) child.kill();
    await exited;
  }
});
