import test from 'node:test';
import assert from 'node:assert/strict';
import { isPreviewSeasonActive, previewVariants } from './preview-state.mjs';

test('season remains enabled through Jan 31 and ends on Feb 1, local calendar', () => {
  assert.equal(isPreviewSeasonActive(new Date(2026, 10, 30, 23, 59)), false);
  assert.equal(isPreviewSeasonActive(new Date(2026, 11, 1, 0, 0)), true);
  assert.equal(isPreviewSeasonActive(new Date(2027, 0, 31, 23, 59)), true);
  assert.equal(isPreviewSeasonActive(new Date(2027, 1, 1, 0, 0)), false);
});

test('season decision ignores time-of-day within the same local date', () => {
  for (const hour of [0, 6, 12, 23]) {
    assert.equal(isPreviewSeasonActive(new Date(2027, 0, 31, hour)), true);
    assert.equal(isPreviewSeasonActive(new Date(2027, 1, 1, hour)), false);
  }
});

test('all three distinct design variants have immutable required view data', () => {
  assert.deepEqual(Object.keys(previewVariants), ['minimal', 'modern', 'original']);
  assert.equal(new Set(Object.values(previewVariants).map(v => v.className)).size, 3);
  for (const variant of Object.values(previewVariants)) {
    assert.ok(variant.name && variant.kicker && variant.headline && variant.copy);
    assert.ok(Object.isFrozen(variant));
  }
});
