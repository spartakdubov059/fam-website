import test from "node:test";
import assert from "node:assert/strict";
import { reviewIdeaContent, reviewDisputedContent } from "../../supabase/functions/moderate/dispute-reviewer.ts";
import { isRetryableModerationFailure, retryDelaySeconds } from "../../supabase/functions/fam-listing-image-worker/retry-policy.js";

test("missing provider key never approves an idea", async () => {
  const result = await reviewIdeaContent("Предлагаю выставку рисунков", "");
  assert.equal(result.action, "pending");
  assert.equal(result.reason_code, "missing_api_key");
});

test("provider failures cannot approve ideas", async t => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("timeout"); });
  assert.equal((await reviewIdeaContent("Предлагаю выставку", "test-key")).action, "pending");
  for (const [status, code] of [[401, "openai_key_rejected"], [429, "openai_rate_limited"], [520, "openai_unavailable"]]) {
    fetchMock.mock.mockImplementation(async () => new Response("", { status }));
    const result = await reviewIdeaContent("Предлагаю выставку", "test-key");
    assert.equal(result.action, "pending");
    assert.equal(result.reason_code, code);
  }
  fetchMock.mock.mockImplementation(async () => Response.json({ choices: [] }));
  assert.equal((await reviewIdeaContent("Предлагаю выставку", "test-key")).reason_code, "openai_invalid_response");
});

test("valid structured approval is accepted only from mocked provider", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ decision: "approve", reason_code: "constructive_idea" }) } }],
  }));
  assert.equal((await reviewIdeaContent("Предлагаю выставку", "test-key")).action, "ok");
  assert.equal((await reviewDisputedContent("Текст", "")).action, "pending");
});

test("retry policy retains bounded backoff and excludes permanent errors", () => {
  assert.equal(isRetryableModerationFailure({ diagnostic_code: "openai_unavailable" }), true);
  assert.equal(isRetryableModerationFailure({ reason_code: "openai_rate_limited" }), true);
  assert.equal(isRetryableModerationFailure({ reason_code: "openai_key_rejected" }), false);
  assert.equal(retryDelaySeconds(1), 60);
  assert.equal(retryDelaySeconds(100), 21600);
});
