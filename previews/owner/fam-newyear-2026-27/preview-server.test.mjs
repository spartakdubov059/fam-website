import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createPreviewServer } from './preview-server.mjs';

test('local preview serves only its three static assets and rejects writes/path traversal', async t => {
  const server = createPreviewServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'none'/);
  assert.match(await page.text(), /Три направления/);

  const controller = await fetch(`${base}/preview-controller.mjs`);
  assert.equal(controller.status, 200);
  assert.match(await controller.text(), /previewVariants/);

  const moduleResponse = await fetch(`${base}/preview-state.mjs`);
  assert.equal(moduleResponse.status, 200);
  assert.match(await moduleResponse.text(), /isPreviewSeasonActive/);

  assert.equal((await fetch(`${base}/missing.txt`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e%2findex.html`)).status, 404);
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
});
