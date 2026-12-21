import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegacySupabaseJwksResolver } from '../auth/legacy-supabase-jwks.mjs';
const issuer = 'https://synthetic.example.test/auth/v1';
const key = { kid: 'one', alg: 'ES256', kty: 'EC', crv: 'P-256', x: 'synthetic', y: 'synthetic' };
test('pins the endpoint, coalesces requests and refreshes on rotation', async () => {
  let clock = 100000, calls = 0, keys = [key];
  const resolve = createLegacySupabaseJwksResolver({ issuer, now: () => clock, fetchImpl: async (url, options) => {
    calls++; assert.equal(url, `${issuer}/.well-known/jwks.json`); assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit'); return new Response(JSON.stringify({ keys }));
  } });
  const results = await Promise.all([resolve('one', 'ES256'), resolve('one', 'ES256')]);
  assert.equal(results[0].kid, 'one'); assert.equal(results[1].kid, 'one'); assert.equal(calls, 1);
  keys = [{ ...key, kid: 'two' }];
  assert.equal(await resolve('two', 'ES256'), null); assert.equal(calls, 1);
  clock += 30000;
  assert.equal((await resolve('two', 'ES256')).kid, 'two'); assert.equal(await resolve('one', 'ES256'), null);
  assert.equal(calls, 2);
});
test('rejects private, duplicate, oversized and unavailable key sets', async () => {
  for (const response of [new Response(JSON.stringify({ keys: [{ ...key, d: 'private' }] })),
    new Response(JSON.stringify({ keys: [key, key] })), new Response('x'.repeat(65537)), new Response('', { status: 503 })]) {
    const resolve = createLegacySupabaseJwksResolver({ issuer, fetchImpl: async () => response });
    assert.equal(await resolve('one', 'ES256'), null);
  }
});
test('rejects insecure or ambiguous issuer configuration', () => {
  for (const value of ['http://synthetic.example.test/auth/v1', `${issuer}?x=1`, `${issuer}/`]) {
    assert.throws(() => createLegacySupabaseJwksResolver({ issuer: value, fetchImpl: fetch }));
  }
});
