import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAgentTaskTimings, validAgentTaskTimings } from '../services/agent-task-timing.mjs';

test('timings exclude missing and reversed timestamps without inventing evidence', () => {
  const result = summarizeAgentTaskTimings([
    { created_micros: '1000', started_micros: '3000', finished_micros: '8000' },
    { created_micros: '9000', started_micros: '8000', finished_micros: null },
  ]);
  assert.deepEqual(result, { sampled: 2, truncated: false, created_to_start: { count: 1, average_ms: 2 },
    start_to_finish: { count: 1, average_ms: 5 } });
  assert.equal(validAgentTaskTimings(result), true);
  assert.equal(validAgentTaskTimings({ ...result, sampled: 0 }), false);
  assert.equal(summarizeAgentTaskTimings([{}]).start_to_finish.average_ms, null);
  assert.equal(summarizeAgentTaskTimings(Array(101).fill({})).truncated, true);
  assert.throws(() => summarizeAgentTaskTimings(Array(102).fill({})));
});
