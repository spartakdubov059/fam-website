import test from 'node:test';
import assert from 'node:assert/strict';
import { isPreviewSeasonActive, previewVariants } from './preview-state.mjs';

test('season boundaries use Moscow dates, including exact midnight', () => {
  assert.equal(isPreviewSeasonActive(new Date('2026-11-30T20:59:59.999Z')), false);
  assert.equal(isPreviewSeasonActive(new Date('2026-11-30T21:00:00.000Z')), true);
  assert.equal(isPreviewSeasonActive(new Date('2027-01-31T20:59:59.999Z')), true);
  assert.equal(isPreviewSeasonActive(new Date('2027-01-31T21:00:00.000Z')), false);
});

test('season decision is independent of host timezone', () => {
  assert.equal(isPreviewSeasonActive(new Date('2027-01-31T00:00:00.000Z')), true);
  assert.equal(isPreviewSeasonActive(new Date('2027-02-01T20:59:59.999Z')), false);
  assert.equal(isPreviewSeasonActive(new Date(Number.NaN)), false);
  assert.equal(isPreviewSeasonActive('2027-01-31'), false);
});

test('all three distinct design variants have immutable required view data', () => {
  assert.deepEqual(Object.keys(previewVariants), ['minimal', 'modern', 'original']);
  assert.equal(new Set(Object.values(previewVariants).map(v => v.className)).size, 3);
  for (const variant of Object.values(previewVariants)) {
    assert.ok(variant.name && variant.kicker && variant.headline && variant.copy);
    assert.ok(Object.isFrozen(variant));
  }
});
