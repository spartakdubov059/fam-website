import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchStaffDeadlines, fetchStaffHandoffs } from '../../scripts/fam-staff-deadlines.mjs';

for (const [name, fetcher] of [['deadlines', fetchStaffDeadlines], ['handoffs', fetchStaffHandoffs]]) {
  test(name + ' rejects redirects before forwarding the bridge token', async () => {
    await assert.rejects(fetcher({
      url: 'https://bridge.example', token: 'synthetic-token',
      fetchImpl: async (url, options) => {
        assert.equal(options.redirect, 'error');
        throw new TypeError('redirect rejected');
      }
    }), /redirect rejected/);
  });
}

import { enqueueInspectorTask, fetchQueueHealth, fetchAgentMetrics, reserveInspectorDispatch,
  fetchDevelopmentAdvisorSnapshots, fetchModerationSummary, reserveOwnerDispatch } from '../../scripts/fam-governance-bridge.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';

test('redirect cannot deliver the synthetic token to another server', async () => {
  let received = 0;
  const sink = createServer((req, res) => { received++; res.end('unexpected'); });
  const origin = createServer((req, res) => {
    res.writeHead(302, { location: 'http://127.0.0.1:' + sink.address().port });
    res.end();
  });
  sink.listen(0, '127.0.0.1'); await once(sink, 'listening');
  origin.listen(0, '127.0.0.1'); await once(origin, 'listening');
  try {
    for (const fetcher of [fetchStaffDeadlines, fetchStaffHandoffs, enqueueInspectorTask,
      fetchQueueHealth, fetchAgentMetrics, reserveInspectorDispatch, fetchDevelopmentAdvisorSnapshots,
      fetchModerationSummary, reserveOwnerDispatch]) {
      await assert.rejects(fetcher({
        url: 'https://bridge.example', token: 'synthetic-token',
        signalCode: 'ci_workflow_failure', eventId: 'ci:123:1', occurrences: 1,
        fetchImpl: (_, options) => fetch('http://127.0.0.1:' + origin.address().port, options)
      }));
    }
    assert.equal(received, 0);
  } finally {
    origin.close(); sink.close();
    origin.closeAllConnections(); sink.closeAllConnections();
  }
});
