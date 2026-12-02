import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = path.dirname(fileURLToPath(import.meta.url));
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/preview-controller.mjs', ['preview-controller.mjs', 'text/javascript; charset=utf-8']],
  ['/preview-state.mjs', ['preview-state.mjs', 'text/javascript; charset=utf-8']],
]);

export function createPreviewServer() {
  return createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    let pathname;
    try { pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname; }
    catch { res.writeHead(400).end(); return; }
    const entry = files.get(pathname);
    if (!entry) { res.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found'); return; }
    try {
      let body = await readFile(path.join(root, entry[0]));
      if (entry[0] === 'index.html') {
        const revisionHash = createHash('sha256');
        for (const filename of ['index.html', 'preview-controller.mjs', 'preview-state.mjs']) {
          const contents = await readFile(path.join(root, filename));
          revisionHash.update(filename);
          revisionHash.update('\0');
          revisionHash.update(contents);
          revisionHash.update('\0');
        }
        body = Buffer.from(body.toString('utf8').replace('__PREVIEW_REVISION__', `sha256:${revisionHash.digest('hex')}`));
      }
      res.writeHead(200, {
        'Content-Type': entry[1],
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(500).end('Preview unavailable'); }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createPreviewServer();
  server.listen(4173, '127.0.0.1', () => console.log('FAM preview: http://127.0.0.1:4173'));
}
