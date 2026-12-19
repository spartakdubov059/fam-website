import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectLegalSources } from './legal-source-monitor.mjs';

const registry = [{ id: '152-fz', url: 'https://pravo.gov.ru/proxy/ips/example' }];
const fetchText = text => async (_url, options) => {
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.body, undefined);
  return new Response(text);
};
const run = (options = {}) => inspectLegalSources({ registry, fetchImpl: fetchText('first'), now: () => 0, ...options });

test('baseline, unchanged and changed bytes remain advisory', async () => {
  const baseline = await run();
  assert.equal(baseline.sources[0].status, 'baseline_required');
  assert.equal(baseline.checked_at, '1970-01-01T00:00:00.000Z');
  assert.equal((await run({ previous: baseline })).sources[0].status, 'unchanged');
  const changed = await run({ previous: baseline, fetchImpl: fetchText('second') });
  assert.equal(changed.sources[0].status, 'changed');
  assert.equal(changed.legal_approval, false);
  assert.equal(changed.review_required, true);
});

test('rejects unsafe URLs, duplicate IDs and mismatched baselines before networking', async () => {
  const never = () => { throw Error('unexpected network'); };
  for (const url of ['http://pravo.gov.ru/doc', 'https://pravo.gov.ru.evil.invalid/doc',
    'https://user@pravo.gov.ru/doc', 'https://pravo.gov.ru/doc?secret=1', 'https://pravo.gov.ru/'])
    assert.equal((await run({ registry: [{ id: '152-fz', url }], fetchImpl: never })).code, 'INVALID_REGISTRY');
  assert.equal((await run({ registry: [...registry, ...registry], fetchImpl: never })).code, 'INVALID_REGISTRY');
  const baseline = await run();
  assert.equal((await run({ previous: { ...baseline, sources: [] }, fetchImpl: never })).code, 'BASELINE_SCOPE_MISMATCH');
});

test('network failures, redirects and empty responses cannot verify a source', async () => {
  for (const fetchImpl of [async () => { throw Error(); }, async () => new Response('', { status: 503 }),
    async () => new Response(''), async () => ({ ok: true, redirected: true })]) {
    const result = await run({ fetchImpl });
    assert.equal(result.complete, false);
    assert.equal(result.sources[0].status, 'unavailable');
    assert.equal(result.legal_approval, false);
  }
});
