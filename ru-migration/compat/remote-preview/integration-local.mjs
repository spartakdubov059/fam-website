// Exercise the gateway against the disposable synthetic staging process only.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { httpPort } from '../local-staging/staging-config.mjs';
import { createPreviewGateway, verifySyntheticBackend } from './gateway.mjs';

await verifySyntheticBackend(httpPort, process.env.FAM_RU_STAGING_RUN_ID);
const token = randomBytes(32).toString('base64url');
const authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
const origin = 'http://127.0.0.1:4264';
const server = createPreviewGateway({ publicOrigin: origin, backendPort: httpPort, accessToken: token });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
function call(path, { method = 'GET', body, cookie, authenticated = true, requestOrigin } = {}) {
  const headers = { host: new URL(origin).host };
  if (authenticated) headers.authorization = authorization;
  if (cookie) headers.cookie = cookie;
  if (requestOrigin) headers.origin = requestOrigin;
  if (body) headers['content-type'] = 'application/x-www-form-urlencoded';
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
}
try {
  assert.equal((await call('/', { authenticated: false })).status, 401);
  assert.equal((await call('/')).status, 200);
  assert.equal((await call('/api/v1/me')).status, 401);
  assert.equal((await call('/local-session', { method: 'POST', body: 'account=admin', requestOrigin: 'https://other.invalid' })).status, 403);
  const login = await call('/local-session', { method: 'POST', body: 'account=student', requestOrigin: origin });
  assert.equal(login.status, 303); assert.equal(login.headers.location, '/');
  const cookie = login.headers['set-cookie'].find(value => value.startsWith('fam_local='))?.split(';')[0];
  assert.ok(cookie);
  const profile = await call('/api/v1/me', { cookie });
  assert.equal(profile.status, 200); assert.equal(JSON.parse(profile.body).profile.role, 'student');
  const oauth = await call('/local-oauth/start');
  assert.equal(oauth.status, 302); assert.ok(oauth.headers.location.startsWith('/local-oauth/authorize?'));
  assert.equal((await call('/local-ready')).status, 404);
  console.log('SYNTHETIC_PREVIEW_GATEWAY_PASS: real staging login, profile, OAuth redirect and access controls');
} finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
