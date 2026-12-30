import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeRequest } from '../../scripts/fam-agent-bridge.mjs';
import { fetchTechnicalObservation } from '../../scripts/fam-technical-health.mjs';
import { fetchWorkerExecutionHealth } from '../../scripts/fam-worker-execution-health.mjs';
import { listLegalObservationDates, recordLegalObservation } from '../../scripts/fam-legal-publication-monitor.mjs';

for (const [name, call] of [
  ['worker bridge', bridgeRequest], ['technical health', fetchTechnicalObservation],
  ['worker health', fetchWorkerExecutionHealth], ['legal dates', listLegalObservationDates],
  ['legal record', recordLegalObservation],
]) {
  test(name + ' rejects redirects before sending a token onward', async () => {
    let called = false;
    await assert.rejects(call({
      url: 'https://bridge.example', token: 'synthetic-token', body: { action: 'health' },
      from: '2026-12-01', to: '2026-12-01', date: '2026-12-01', ids: ['1234202612010001'],
      fetchImpl: async (_, options) => {
        called = true;
        assert.equal(options.redirect, 'error');
        throw new Error('synthetic_redirect');
      },
    }), /synthetic_redirect/);
    assert.equal(called, true);
  });
}
