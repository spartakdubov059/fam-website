import test from 'node:test';
import assert from 'node:assert/strict';
import { verifySharedSyntheticSource, syntheticSchemaDigest } from './local-staging/shared-synthetic-source.mjs';

const runId = 'a'.repeat(32);
const build = '107940985ae88ca5c0d1e14dfab470fad7751946';
const fetchImpl = async url => new Response(url.endsWith('/local-ready') ? runId
  : url.endsWith('/local-build') ? build
    : JSON.stringify({ mode: 'local-synthetic', services: { database: true, auth: 'synthetic-only' } }));

test('shared preview requires the known schema, loopback ports and live source identity', async () => {
  assert.equal(await syntheticSchemaDigest(), '124c06a1d0c2a0406971c00edb5ebbdacf84e29568e4d67518395f58cc51cf36');
  await verifySharedSyntheticSource({ runId, httpPort: 4230, ydbPort: 2228, fetchImpl });
  await assert.rejects(verifySharedSyntheticSource({ runId, httpPort: 4230, ydbPort: 2136, fetchImpl }));
  await assert.rejects(verifySharedSyntheticSource({ runId: 'b'.repeat(32), httpPort: 4230, ydbPort: 2228, fetchImpl }));
  await assert.rejects(verifySharedSyntheticSource({ runId, httpPort: 4230, ydbPort: 2228,
    fetchImpl: async () => new Response('unavailable', { status: 503 }) }));
});
