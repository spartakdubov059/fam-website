import test from 'node:test';
import assert from 'node:assert/strict';
import { YANDEX_TIMER_JOBS } from '../app/backend/yandex-timer-jobs.mjs';
import { assessYandexTimerCoverage } from './yandex-timer-coverage.mjs';

test('coverage requires every runtime job, including deletion recovery', () => {
  const map = Object.fromEntries(Object.keys(YANDEX_TIMER_JOBS).map((job, i) => ['trigger-' + i, job]));
  assert.equal(assessYandexTimerCoverage(map).ok, true);
  assert.equal(assessYandexTimerCoverage(map).cloud_verified, false);
  delete map[Object.keys(map).find(id => map[id] === 'account_deletion_recovery')];
  assert.deepEqual(assessYandexTimerCoverage(map).missing, ['account_deletion_recovery']);
});

test('unknown jobs, invalid IDs and malformed maps fail closed', () => {
  for (const map of [null, [], { short: 'runtime_health' }, { 'trigger-123': 'unknown' }])
    assert.equal(assessYandexTimerCoverage(map).code, 'INVALID_TIMER_MAP');
});
