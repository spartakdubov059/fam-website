import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalDatabaseReadiness } from './database-readiness.mjs';

test('checks the database, coalesces probes and recovers after failure', async () => {
  let calls = 0, available = false;
  const ready = createLocalDatabaseReadiness(async () => { calls++; if (!available) throw Error('offline'); return true; });
  assert.deepEqual(await Promise.all([ready(), ready()]), [false, false]);
  assert.equal(calls, 1);
  available = true;
  assert.equal(await ready(), true);
  assert.equal(calls, 2);
});

test('a stalled database is not reported ready', async () => {
  const ready = createLocalDatabaseReadiness(() => new Promise(() => {}), 10);
  assert.equal(await ready(), false);
});
