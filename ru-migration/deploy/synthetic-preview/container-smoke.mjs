// Runs inside the isolated upload image. Simulates only the TLS proxy's Host
// header; it does not verify a real provider, TLS certificate or cloud billing.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { pathToFileURL } from 'node:url';

export async function checkPreviewContainer({ origin, token, port }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || !/^[A-Za-z0-9_-]{43,128}$/.test(token || '')
      || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error('INVALID_CONFIGURATION');
  const authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  function call(path, { authenticated = true, method = 'GET', body, cookie } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
        host: url.host, ...(authenticated ? { authorization } : {}),
        ...(method !== 'GET' ? { origin, 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(cookie ? { cookie } : {}),
      } }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.setTimeout(15000, () => req.destroy(Error('REQUEST_TIMEOUT')));
      req.on('error', reject);
      req.end(body);
    });
  }
  // The process may still be starting when docker exec runs.
  let health;
  for (let i = 0; i < 60; i++) {
    try { health = await call('/api/health'); break; }
    catch (error) {
      if (error.code !== 'ECONNREFUSED' && error.code !== 'ECONNRESET') throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  assert.equal(health?.status, 200);
  const state = JSON.parse(health.bytes);
  assert.equal(state.mode, 'synthetic-ephemeral-preview');
  assert.equal(state.production_ready, false);
  assert.equal((await call('/', { authenticated: false })).status, 401);
  const login = await call('/preview/login', { method: 'POST', body: 'account=student' });
  assert.equal(login.status, 303);
  const session = login.headers['set-cookie']?.[0];
  assert.ok(session?.includes('Secure') && session.includes('HttpOnly'));
  const cookie = session.split(';')[0];
  const feed = await call('/api/v1/listings', { cookie });
  assert.equal(feed.status, 200);
  const listing = JSON.parse(feed.bytes).listings.find(row => row.photo_url);
  assert.ok(listing);
  const photo = await call(listing.photo_url, { cookie });
  assert.equal(photo.status, 200);
  assert.match(photo.headers['content-type'] || '', /^image\//);
  assert.ok(photo.bytes.length > 0);
  return { accessGate: true, syntheticLogin: true, feed: true, privatePhoto: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await checkPreviewContainer({ origin: process.env.FAM_RU_PREVIEW_ORIGIN,
      token: process.env.FAM_RU_PREVIEW_ACCESS_TOKEN, port: Number(process.env.PORT) })));
  } catch {
    console.error('PREVIEW_CONTAINER_SMOKE_FAILED');
    process.exitCode = 1;
  }
}
