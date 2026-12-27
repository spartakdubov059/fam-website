// Serve committed web changes over an existing loopback synthetic backend.
// The backend and its synthetic data are shared with the upstream preview.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 8 * 1024 * 1024 });
const revision = value => {
  if (!value || value.startsWith('-')) throw Error('A Git revision is required');
  return git('rev-parse', '--verify', '--end-of-options', value + '^{commit}').toString().trim();
};
const port = value => {
  if (!/^[0-9]{4,5}$/.test(value || '') || +value < 1024 || +value > 65535) throw Error('Invalid loopback port');
  return +value;
};
const [baseArg, overlayArg, upstreamArg, listenArg] = process.argv.slice(2);
const baseRevision = revision(baseArg), overlayRevision = revision(overlayArg);
const upstreamPort = port(upstreamArg), listenPort = port(listenArg);
if (upstreamPort === listenPort) throw Error('Ports must differ');
git('merge-base', '--is-ancestor', baseRevision, overlayRevision);
const files = git('diff', '--name-only', '--no-renames', '-z', baseRevision, overlayRevision, '--', 'ru-migration/app')
  .toString().split('\0').filter(Boolean);
const assets = new Map();
for (const file of files) {
  if (file.startsWith('ru-migration/app/backend/test/')) continue;
  const match = /^ru-migration\/app\/web\/([a-z0-9][a-z0-9._/-]*\.(js|css))$/i.exec(file);
  if (!match || match[1].split('/').some(part => part === '..' || part === '.'))
    throw Error('Preview requires a new backend snapshot for: ' + file);
  const body = git('show', `${overlayRevision}:${file}`);
  assets.set('/' + match[1], { body, type: match[2] === 'js' ? 'text/javascript' : 'text/css',
    sha256: createHash('sha256').update(body).digest('hex') });
}
if (!assets.size) throw Error('No web changes to preview');
const upstream = `http://127.0.0.1:${upstreamPort}`;
const origin = `http://localhost:${listenPort}`;
const build = await fetch(upstream + '/local-build', { redirect: 'error', signal: AbortSignal.timeout(3000) });
const health = await fetch(upstream + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(3000) });
const state = await health.json();
if (!build.ok || await build.text() !== baseRevision || state.mode !== 'local-synthetic'
    || state.services?.database !== true || state.services?.auth !== 'synthetic-only')
  throw Error('Expected synthetic backend is unavailable');

createServer((req, res) => {
  const reject = () => { res.writeHead(403); res.end(); };
  if (req.headers.host !== `localhost:${listenPort}` || !req.url?.startsWith('/')
      || req.url.startsWith('//') || req.url.includes('\\')) return reject();
  if ((req.headers.origin && req.headers.origin !== origin)
      || (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== origin)) return reject();
  const url = new URL(req.url, origin), asset = assets.get(url.pathname);
  if (asset && ['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(200, { 'content-type': asset.type + '; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', etag: '"' + asset.sha256 + '"' });
    return res.end(req.method === 'HEAD' ? undefined : asset.body);
  }
  if (url.pathname === '/local-overlay' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ baseRevision, overlayRevision, sharedSyntheticData: true,
      assets: Object.fromEntries([...assets].map(([path, value]) => [path, value.sha256])) }));
  }
  const headers = { ...req.headers, host: `127.0.0.1:${upstreamPort}` };
  if (headers.origin) headers.origin = upstream;
  const proxy = request(upstream + req.url, { method: req.method, headers }, response => {
    const out = { ...response.headers };
    if (typeof out.location === 'string' && out.location.startsWith(upstream + '/'))
      out.location = origin + out.location.slice(upstream.length);
    res.writeHead(response.statusCode, out); response.pipe(res);
  });
  proxy.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.on('aborted', () => proxy.destroy()); req.pipe(proxy);
}).listen(listenPort, '127.0.0.1', () => console.log(`Synthetic preview: ${origin} (shared data)`));
