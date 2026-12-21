import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../web/pwa.js', import.meta.url), 'utf8');

test('secure pages register offline support even after the load event', () => {
  const calls = [];
  runInNewContext(source, { isSecureContext: true, navigator: { serviceWorker: {
    register: (path, options) => { calls.push([path, options.updateViaCache]); return Promise.resolve(); },
  } } });
  assert.deepEqual(calls, [['/sw.js', 'none']]);
});

test('insecure pages never register a service worker', () => {
  let called = false;
  runInNewContext(source, { isSecureContext: false, navigator: { serviceWorker: { register: () => { called = true; } } } });
  assert.equal(called, false);
});
