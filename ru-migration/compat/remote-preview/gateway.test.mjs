import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createPreviewGateway, verifySyntheticBackend } from './gateway.mjs';

const token = randomBytes(32).toString('base64url');
const authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
const origin = 'http://127.0.0.1:4264';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const close = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
function call(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { host: new URL(origin).host, ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
}

test('gateway rejects unsafe configuration', () => {
  for (const options of [
    { publicOrigin: 'http://public.example', backendPort: 4178, accessToken: token },
    { publicOrigin: 'https://public.example', backendPort: 4178, accessToken: token },
    { publicOrigin: origin, backendPort: 4178, accessToken: 'short' },
    { publicOrigin: origin + '/nested', backendPort: 4178, accessToken: token },
    { publicOrigin: origin, backendPort: 80, accessToken: token },
  ]) assert.throws(() => createPreviewGateway(options));
});

test('gateway authenticates, checks origin and confines requests and redirects to the synthetic backend', async () => {
  const runId = 'a'.repeat(32), received = [];
  let backendPort;
  const backend = createServer((req, res) => {
    if (req.url === '/local-ready') { res.end(runId); return; }
    received.push({ url: req.url, headers: req.headers, method: req.method });
    if (req.url === '/local-session') {
      res.writeHead(303, { location: 'http://127.0.0.1:' + backendPort + '/#profile',
        'set-cookie': 'fam_local=synthetic; HttpOnly; SameSite=Strict; Path=/' }); res.end(); return;
    }
    if (req.url === '/local-mail') { res.writeHead(302, { location: 'https://external.invalid/' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('synthetic');
  });
  backendPort = await listen(backend);
  const gateway = createPreviewGateway({ publicOrigin: origin, backendPort, accessToken: token });
  const port = await listen(gateway);
  try {
    await verifySyntheticBackend(backendPort, runId);
    await assert.rejects(verifySyntheticBackend(backendPort, 'b'.repeat(32)));
    assert.equal((await call(port, '/')).status, 401);
    assert.equal((await call(port, '/', { headers: { authorization, host: 'attacker.invalid' } })).status, 403);
    assert.equal((await call(port, '/', { headers: { authorization, 'sec-fetch-site': 'cross-site' } })).status, 403);
    assert.equal((await call(port, '/local-ready', { headers: { authorization } })).status, 404);
    assert.equal((await call(port, '/sw.js', { headers: { authorization } })).status, 404);
    assert.equal((await call(port, '/assets/%2e%2e/local-ready', { headers: { authorization } })).status, 400);
    assert.equal((await call(port, '/local-session', { method: 'POST', headers: { authorization, origin: 'https://attacker.invalid' } })).status, 403);
    const login = await call(port, '/local-session', { method: 'POST',
      headers: { authorization, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'account=student' });
    assert.equal(login.status, 303); assert.equal(login.headers.location, '/#profile');
    assert.match(login.headers['set-cookie'][0], /HttpOnly/);
    assert.equal(received[0].headers.authorization, undefined);
    assert.equal(received[0].headers.origin, 'http://127.0.0.1:' + backendPort);
    const profile = await call(port, '/api/v1/me', { headers: { authorization, cookie: 'fam_local=synthetic' } });
    assert.equal(profile.body, 'synthetic'); assert.equal(received[1].headers.cookie, 'fam_local=synthetic');
    assert.match(profile.headers['content-security-policy'], /worker-src 'none'/);
    assert.equal(profile.headers['cache-control'], 'no-store');
    assert.equal((await call(port, '/local-mail', { headers: { authorization } })).status, 502);
    assert.equal((await call(port, '/', { method: 'POST', headers: { authorization, origin, 'content-length': '7000000' } })).status, 413);
  } finally { await close(gateway); await close(backend); }
});

test('TLS preview authenticates a real HTTPS connection and secures cookies', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { request: httpsRequest } = await import('node:https');
  const dir = mkdtempSync(join(tmpdir(), 'volna-preview-tls-'));
  let backend, gateway;
  try {
    const config = join(dir, 'openssl.cnf'), key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
    writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n');
    execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,'-keyout',key,'-out',cert], { stdio: 'ignore' });
    backend = createServer((req, res) => {
      res.writeHead(200, { 'set-cookie': 'fam_local=synthetic; HttpOnly; SameSite=Strict; Path=/' });
      res.end('synthetic');
    });
    const backendPort = await listen(backend);
    const ca = readFileSync(cert);
    gateway = createPreviewGateway({ publicOrigin: 'https://127.0.0.1:4264', backendPort,
      accessToken: token, tls: { key: readFileSync(key), cert: ca } });
    const port = await listen(gateway);
    const fetchTLS = headers => new Promise((resolve, reject) => {
      const req = httpsRequest({ hostname: '127.0.0.1', port, path: '/', ca, servername: 'localhost',
        headers: { host: '127.0.0.1:4264', ...headers } }, res => {
        const authorized = res.socket.authorized;
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, authorized }));
      });
      req.on('error', reject); req.end();
    });
    assert.equal((await fetchTLS({})).status, 401);
    assert.equal((await fetchTLS({ authorization, host: 'attacker.invalid' })).status, 403);
    const response = await fetchTLS({ authorization });
    assert.equal(response.authorized, true);
    assert.equal(response.status, 200);
    assert.match(response.headers['set-cookie'][0], /; Secure$/);
    assert.match(response.headers['strict-transport-security'], /max-age=/);
  } finally {
    if (gateway) await close(gateway);
    if (backend) await close(backend);
    rmSync(dir, { recursive: true, force: true });
  }
});
