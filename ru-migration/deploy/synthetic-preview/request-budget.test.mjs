import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreviewRequestBudget } from './request-budget.mjs';

test('limits concurrent requests and releases a slot only once', () => {
  const admit = createPreviewRequestBudget({ requestsPerMinute: 4, concurrent: 2 });
  const first = admit(), second = admit();
  assert.equal(admit(), null);
  first(); first();
  const third = admit();
  assert.equal(admit(), null);
  second(); third();
  assert.equal(typeof admit(), 'function');
  assert.equal(admit(), null);
});

test('resets the minute budget without dropping active requests', () => {
  let time = 0;
  const admit = createPreviewRequestBudget({ requestsPerMinute: 1, concurrent: 1, now: () => time });
  const release = admit();
  time = 60000;
  assert.equal(admit(), null);
  release();
  const next = admit();
  assert.equal(typeof next, 'function');
  next();
  assert.equal(admit(), null);
});

test('rejects invalid limits', () => {
  assert.throws(() => createPreviewRequestBudget({ concurrent: 0 }), TypeError);
  assert.throws(() => createPreviewRequestBudget({ requestsPerMinute: Infinity }), TypeError);
});
