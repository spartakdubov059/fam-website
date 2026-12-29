import test from 'node:test';
import assert from 'node:assert/strict';
import { isSequentialRestoreEndpoint, isSyntheticReplayEndpoint } from './synthetic-loopback-endpoint.mjs';

test('sequential replay accepts only its distinct loopback restore port', () => {
  const env = { FAM_RU_SYNTHETIC_SEQUENTIAL: '1', FAM_RU_SYNTHETIC_SOURCE_PORT: '2236',
    FAM_RU_SYNTHETIC_RESTORE_PORT: '2237' };
  const restore = 'grpc://127.0.0.1:2237/local';
  assert.equal(isSequentialRestoreEndpoint(restore, env), true);
  assert.equal(isSequentialRestoreEndpoint(restore, {}), false);
  assert.equal(isSequentialRestoreEndpoint('grpc://example.com:2237/local', env), false);
  assert.equal(isSequentialRestoreEndpoint('grpc://127.0.0.1:55432/local',
    { ...env, FAM_RU_SYNTHETIC_RESTORE_PORT: '55432' }), false);
  assert.equal(isSequentialRestoreEndpoint('grpc://127.0.0.1:2236/local',
    { ...env, FAM_RU_SYNTHETIC_RESTORE_PORT: '2236' }), false);
  assert.equal(isSyntheticReplayEndpoint(restore, env), true);
  assert.equal(isSyntheticReplayEndpoint(restore, {}), false);
});
