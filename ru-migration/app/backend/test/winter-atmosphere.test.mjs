import test from 'node:test';
import assert from 'node:assert/strict';
import { winterTime, winterActive } from '../../web/winter-atmosphere.js';

test('winter artwork follows local hours and the original season cutoff', () => {
  for (const [hour, expected] of [[4, 'night'], [5, 'morning'], [9, 'morning'], [10, 'day'],
    [16, 'day'], [17, 'evening'], [20, 'evening'], [21, 'night']]) {
    assert.equal(winterTime(new Date(2026, 11, 16, hour)), expected);
  }
  assert.equal(winterActive(new Date('2027-01-31T20:59:59.999Z')), true);
  assert.equal(winterActive(new Date('2027-01-31T21:00:00.000Z')), false);
  assert.equal(winterActive(new Date(NaN)), false);
});
