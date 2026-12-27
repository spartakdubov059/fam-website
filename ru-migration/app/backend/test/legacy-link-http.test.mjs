import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequestHandler } from '../server.mjs';
import { createLegacyLinkHttp } from '../services/legacy-link-http.mjs';

test('link HTTP requires explicit configuration and rejects unsafe requests before service calls', async () => {
  let calls = 0;
  const service = { async issue() { calls++; return { ok: true, challengeId: 'a'.repeat(64) }; },
    async link() { calls++; return { ok: false }; } };
  assert.throws(() => createLegacyLinkHttp({ origin: 'http://example.test', issuer: service, linker: service }));
  const api = createLegacyLinkHttp({ origin: 'https://fam.example', issuer: service, linker: service });
  const server = createServer(createRequestHandler({ legacyLinkApi: api }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/account-link/challenge`;
  const post = (body, headers = {}) => fetch(url, { method: 'POST', headers: {
    origin: 'https://fam.example', 'content-type': 'application/json', ...headers }, body });
  try {
    assert.equal((await post('{}', { origin: 'https://attacker.example' })).status, 403);
    assert.equal((await post('{}', { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('{')).status, 400);
    assert.equal((await post('x'.repeat(12_289))).status, 413);
    assert.equal((await fetch(url)).status, 404);
    assert.equal(calls, 0);
    assert.deepEqual(await (await post('{}')).json(), { ok: true, challengeId: 'a'.repeat(64) });
    assert.equal(calls, 1);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('unconfigured link routes stay closed', async () => {
  const server = createServer(createRequestHandler());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/account-link/confirm`, { method: 'POST' });
    assert.equal(response.status, 503);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('local HTTP origin is restricted to literal loopback names', () => {
  const service = { issue() {}, link() {} };
  assert.doesNotThrow(() => createLegacyLinkHttp({ origin: 'http://localhost:4230', issuer: service, linker: service }));
  for (const origin of ['http://localhost.example:4230', 'http://example.test:4230', 'http://127.0.0.2:4230'])
    assert.throws(() => createLegacyLinkHttp({ origin, issuer: service, linker: service }));
});
