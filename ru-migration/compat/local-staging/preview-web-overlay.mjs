// Loopback-only preview of a committed messages.js over the existing synthetic
// stand. All API and media requests use the original synthetic server.
import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const origin = 'http://localhost:4237';
const upstream = 'http://127.0.0.1:4236';
const baseRevision = '7f90d6432e112b181e058c866ec89b1e0418f715';
const overlayRevision = '123a99dcae113eee3a5ff8e005215b60a4853944';
const styleRevision = 'cc9509aa1aa68d682f9fa2aa8c3c8d2d69f6ff22';
const assets = new Map([
  ['/messages.js', { file: 'messages.js', type: 'text/javascript', sha256: '653a18fcb91d211da4319e3091bd9301a04ca13ba8ecfac34d2b34ec7bdbeea5' }],
  ['/shell.css', { file: 'shell.css', type: 'text/css', sha256: '1d822507ee3c6d407d4dcca619234b1257102435366e968e5ffa44247c5eb38b' }],
]);

const build = await fetch(upstream + '/local-build', { redirect: 'error', signal: AbortSignal.timeout(3000) });
const health = await fetch(upstream + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(3000) });
const state = await health.json();
if (!build.ok || await build.text() !== baseRevision || state.mode !== 'local-synthetic'
    || state.services?.database !== true || state.services?.auth !== 'synthetic-only')
  throw Error('Expected synthetic preview is unavailable');
for (const asset of assets.values()) {
  asset.body = await readFile(new URL('../../app/web/' + asset.file, import.meta.url));
  if (createHash('sha256').update(asset.body).digest('hex') !== asset.sha256)
    throw Error('Overlay asset differs from the reviewed revision: ' + asset.file);
}

createServer((req, res) => {
  const reject = () => { res.writeHead(403); res.end(); };
  if (req.headers.host !== 'localhost:4237' || !req.url?.startsWith('/') || req.url.startsWith('//')) return reject();
  if (req.headers.origin && req.headers.origin !== origin) return reject();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== origin) return reject();
  const url = new URL(req.url, origin);
  const asset = assets.get(url.pathname);
  if (asset && ['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(200, { 'content-type': asset.type + '; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', etag: '"' + asset.sha256 + '"' });
    return res.end(req.method === 'HEAD' ? undefined : asset.body);
  }
  if (url.pathname === '/local-overlay' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ baseRevision, overlayRevision, styleRevision,
      assets: Object.fromEntries([...assets].map(([path, asset]) => [path, asset.sha256])) }));
  }
  const headers = { ...req.headers, host: '127.0.0.1:4236' };
  if (headers.origin) headers.origin = upstream;
  const proxy = request(upstream + req.url, { method: req.method, headers }, response => {
    const out = { ...response.headers };
    if (typeof out.location === 'string' && out.location.startsWith(upstream + '/'))
      out.location = origin + out.location.slice(upstream.length);
    res.writeHead(response.statusCode, out);
    response.pipe(res);
  });
  proxy.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.on('aborted', () => proxy.destroy());
  req.pipe(proxy);
}).listen(4237, '127.0.0.1', () => console.log('Synthetic preview: ' + origin));
