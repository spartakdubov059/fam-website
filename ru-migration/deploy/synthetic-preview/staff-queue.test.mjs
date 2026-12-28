import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewStaffQueue } from './staff-queue.mjs';

test('real restricted worker completes a bounded, idempotent synthetic queue task', async () => {
  let time = Date.UTC(2026, 11, 1);
  const queue = createPreviewStaffQueue({ now: () => time });
  const results = await Promise.all([queue.runHealthCheck(), queue.runHealthCheck()]);
  assert.equal(results.reduce((n, r) => n + r.completed, 0), 1);
  assert.ok(results.every(r => r.content_read === false));
  const state = queue.snapshot();
  assert.equal(state.statuses.completed, 1);
  assert.equal(state.history[0].status, 'completed');
  assert.match(state.history[0].summary, /Служебная очередь проверена/);
  for (let i = 1; i < 100; i++) {
    time += 60000;
    assert.equal((await queue.runHealthCheck()).completed, 1);
  }
  time += 60000;
  await assert.rejects(queue.runHealthCheck(), /queue_full/);
  assert.equal(queue.snapshot().statuses.completed, 100);
  assert.equal(queue.snapshot().history.length, 10);
});
