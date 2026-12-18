import test from "node:test";
import assert from "node:assert/strict";
import { createRequestBudget, isRetryableModelFormatError, modelFormatError } from "../../scripts/local-model-budget.mjs";

test("shared budget limits requests across stages", () => {
  let time = 0;
  const budget = createRequestBudget({ maxRequests: 2, maxElapsedMs: 100, now: () => time });
  assert.equal(budget.reserve(80), 80);
  time = 70;
  assert.equal(budget.reserve(80), 30);
  assert.throws(() => budget.reserve(80), /exhausted/);
  assert.deepEqual(budget.metrics(), { requests: 2, elapsed_ms: 70 });
});

test("elapsed deadline prevents another request even with attempts left", () => {
  let time = 0;
  const budget = createRequestBudget({ maxRequests: 5, maxElapsedMs: 10, now: () => time });
  time = 10;
  assert.throws(() => budget.reserve(50), /exhausted/);
  assert.equal(budget.metrics().requests, 0);
});

test("only format errors qualify for a retry", () => {
  assert.equal(isRetryableModelFormatError(modelFormatError(new Error("parse"))), true);
  assert.equal(isRetryableModelFormatError(new Error("timeout")), false);
});
