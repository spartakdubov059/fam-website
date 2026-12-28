// Access gateway for a disposable synthetic preview. Never routes to a live API.
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const digest = value => createHash('sha256').update(value).digest();
const MAX_BODY = 6 * 1024 * 1024;
const localRoutes = new Set(['/local-oauth/start', '/local-oauth/authorize', '/local-session',
  '/local-identities', '/local-mail', '/local-staff', '/local-tools', '/local-tools.css',
  '/local-link', '/local-link-demo.js', '/local-link/authorize', '/local-link/source-proof']);
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const loopback = hostname => ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);

export function createPreviewGateway({ publicOrigin, backendPort, accessToken, tls } = {}) {
  const origin = new URL(publicOrigin);
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
      || !Number.isInteger(backendPort) || backendPort < 1024 || backendPort > 65535
      || typeof accessToken !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(accessToken)
      || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback(origin.hostname) && !tls))
      || (origin.protocol === 'https:' && (!tls?.key || !tls?.cert))) {
    throw new TypeError('complete TLS preview configuration required');
  }
  const internal = 'http://127.0.0.1:' + backendPort;
  const expected = digest('demo:' + accessToken);
  let active = 0, windowStart = Date.now(), requests = 0;
  const respond = (res, status, extra = {}) => {
    res.writeHead(status, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      ...(tls ? { 'strict-transport-security': 'max-age=31536000' } : {}), ...extra });
    res.end();
  };
  const handler = async (req, res) => {
    if (req.headers.host !== origin.host || !methods.has(req.method)) return respond(res, 403);
    if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return respond(res, 403);
    const auth = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(req.headers.authorization || '');
    const decoded = auth ? Buffer.from(auth[1], 'base64') : Buffer.alloc(0);
    if (!auth || decoded.toString('base64') !== auth[1] || !timingSafeEqual(digest(decoded), expected))
      return respond(res, 401, { 'www-authenticate': 'Basic realm="Synthetic preview", charset="UTF-8"' });
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== origin.origin) return respond(res, 403);
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')
        || /\\|%(?:2f|5c|25|2e)/i.test(req.url.split('?')[0])) return respond(res, 400);
    let url;
    try { url = new URL(req.url, internal); } catch { return respond(res, 400); }
    const pathname = url.pathname;
    if (pathname === '/sw.js') return respond(res, 404);
    const asset = /^\/(?:[A-Za-z0-9_-]+\.(?:html|js|css|json|webmanifest|ico)|assets\/[A-Za-z0-9_./-]+)$/.test(pathname);
    if (!(pathname === '/' || asset || pathname.startsWith('/api/v1/') || pathname.startsWith('/auth/yandex/')
        || localRoutes.has(pathname)) || pathname.includes('..')) return respond(res, 404);
    const now = Date.now();
    if (now - windowStart >= 60000) { windowStart = now; requests = 0; }
    if (++requests > 600 || active >= 16) return respond(res, 429);
    const declared = req.headers['content-length'];
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY)) return respond(res, 413);
    active++;
    res.once('close', () => { active--; });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) { respond(res, 413); return; }
        chunks.push(chunk);
      }
      const headers = { host: new URL(internal).host };
      for (const name of ['accept', 'content-type', 'cookie']) if (req.headers[name]) headers[name] = req.headers[name];
      if (!['GET', 'HEAD'].includes(req.method)) headers.origin = internal;
      const upstream = httpRequest({ hostname: '127.0.0.1', port: backendPort, path: url.pathname + url.search,
        method: req.method, headers, timeout: 15000 }, upstreamRes => {
        const output = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
        if (tls) output['strict-transport-security'] = 'max-age=31536000';
        if (upstreamRes.headers['content-type']) output['content-type'] = upstreamRes.headers['content-type'];
        const previewPolicy = "worker-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'";
        output['content-security-policy'] = upstreamRes.headers['content-security-policy']
          ? upstreamRes.headers['content-security-policy'] + ', ' + previewPolicy : previewPolicy;
        if (upstreamRes.headers.location) {
          let target;
          try { target = new URL(upstreamRes.headers.location, internal); } catch { target = null; }
          if (!target || target.origin !== internal) { upstreamRes.resume(); respond(res, 502); return; }
          output.location = target.pathname + target.search + target.hash;
        }
        if (upstreamRes.headers['set-cookie']) {
          if (upstreamRes.headers['set-cookie'].some(value => /;\s*domain=/i.test(value))) {
            upstreamRes.resume(); respond(res, 502); return;
          }
          output['set-cookie'] = upstreamRes.headers['set-cookie'].map(value => tls && !/;\s*secure(?:;|$)/i.test(value) ? value + '; Secure' : value);
        }
        res.writeHead(upstreamRes.statusCode || 502, output);
        upstreamRes.on('error', () => res.destroy());
        upstreamRes.pipe(res);
      });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => { if (!res.headersSent) respond(res, 502); else res.destroy(); });
      res.once('close', () => upstream.destroy());
      upstream.end(Buffer.concat(chunks));
    } catch { if (!res.headersSent) respond(res, 400); else res.destroy(); }
  };
  const server = tls ? httpsServer({ ...tls, minVersion: 'TLSv1.2' }, handler) : httpServer(handler);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  return server;
}

export async function verifySyntheticBackend(backendPort, runId) {
  if (!Number.isInteger(backendPort) || backendPort < 1024 || backendPort > 65535 || !/^[a-f0-9]{32}$/.test(runId || ''))
    throw new Error('synthetic backend identity required');
  const response = await fetch('http://127.0.0.1:' + backendPort + '/local-ready', { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok || await response.text() !== runId) throw new Error('synthetic backend identity mismatch');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const env = process.env;
  const bind = env.FAM_RU_DEMO_BIND || '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(bind) || (bind === '0.0.0.0' && env.FAM_RU_DEMO_ALLOW_PUBLIC_BIND !== '1'))
    throw new Error('public bind requires explicit configuration');
  const origin = new URL(env.FAM_RU_DEMO_ORIGIN);
  const tls = origin.protocol === 'https:' ? { key: await readFile(env.FAM_RU_DEMO_TLS_KEY_FILE),
    cert: await readFile(env.FAM_RU_DEMO_TLS_CERT_FILE) } : undefined;
  if (bind === '0.0.0.0' && !tls) throw new Error('public bind requires TLS');
  const backendPort = Number(env.FAM_RU_DEMO_BACKEND_PORT);
  await verifySyntheticBackend(backendPort, env.FAM_RU_DEMO_BACKEND_RUN_ID);
  const server = createPreviewGateway({ publicOrigin: env.FAM_RU_DEMO_ORIGIN, backendPort, accessToken: env.FAM_RU_DEMO_ACCESS_TOKEN, tls });
  const port = Number(env.FAM_RU_DEMO_PORT || 8443);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === backendPort) throw new Error('invalid gateway port');
  server.listen(port, bind, () => console.log('Synthetic preview gateway listening'));
}
