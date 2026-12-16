import assert from "node:assert/strict";
import test from "node:test";
import { isRetryableStatus } from "../../fixtures/qwen-skill-pilot/retry-policy.mjs";

test("retries rate limits and server errors only", () => {
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(200), false);
  assert.equal(isRetryableStatus(400), false);
  assert.equal(isRetryableStatus(401), false);
  assert.equal(isRetryableStatus(404), false);
  assert.equal(isRetryableStatus(600), false);
  assert.equal(isRetryableStatus(700), false);
});

test("rejects malformed status values", () => {
  assert.equal(isRetryableStatus("503"), false);
  assert.equal(isRetryableStatus(null), false);
});
