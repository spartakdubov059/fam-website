import test from "node:test";
import assert from "node:assert/strict";
import { focusedPromptContract } from "../../scripts/fam-reviewed-prompt-context.mjs";

test("reviewed prompt includes type boundaries and known behavior exactly once", () => {
  const contract = focusedPromptContract("index.html", "listingPhotoStatusText");
  assert.ok(contract.reviewed_behavior_cases.some(c => c.args[0] === "pending" && c.expected));
  assert.deepEqual(contract.reviewed_type_cases.map(c => c.args), [[["pending"]], [["manual_review"]], [["failed"]]]);
  const cases = [...contract.reviewed_behavior_cases, ...contract.reviewed_type_cases];
  assert.equal(new Set(cases.map(c => JSON.stringify(c.args))).size, cases.length);
  assert.ok(contract.reviewed_type_cases.every(c => c.expected === ""));
});

test("reviewed boundaries are scoped and callers cannot mutate them", () => {
  assert.deepEqual(focusedPromptContract("js/other.js", "listingPhotoStatusText"),
    { reviewed_behavior_cases: [], reviewed_type_cases: [] });
  const first = focusedPromptContract("index.html", "listingPhotoStatusText");
  first.reviewed_type_cases[0].args[0][0] = "changed";
  assert.equal(focusedPromptContract("index.html", "listingPhotoStatusText").reviewed_type_cases[0].args[0][0], "pending");
});

test("reviewed candidate rejects coercion and accepts the complete reviewed contract", async () => {
  const { checkReviewedCandidate } = await import("../../scripts/fam-reviewed-prompt-context.mjs");
  const bad = `function listingPhotoStatusText(value) {
  const labels = { pending: "Фото скрыто до завершения проверки", manual_review: "Фото ждёт дополнительной проверки", rejected: "Фото не прошло проверку", failed: "Фото нужно загрузить повторно" };
  return Object.hasOwn(labels, value) ? labels[value] : "";
}`;
  const good = bad.replace("return Object.hasOwn", 'if (typeof value !== "string") return "";\n  return Object.hasOwn');
  assert.equal(checkReviewedCandidate("index.html", "listingPhotoStatusText", bad), "failed");
  assert.equal(checkReviewedCandidate("index.html", "listingPhotoStatusText", good), "passed");
  assert.equal(checkReviewedCandidate("index.html", "other", good), "not_applicable");
});

test("feedback contains only reviewed failing inputs and expected values", async () => {
  const { reviewedCandidateFeedback } = await import("../../scripts/fam-reviewed-prompt-context.mjs");
  const source = `function listingPhotoStatusText(value) {
  return typeof value === "string" ? "" : "";
}`;
  const result = reviewedCandidateFeedback("index.html", "listingPhotoStatusText", source);
  assert.equal(result.state, "failed");
  assert.equal(result.failed_cases.length, 4);
  assert.ok(result.failed_cases.every(c => c.expected && typeof c.args[0] === "string"));
  assert.deepEqual(reviewedCandidateFeedback("index.html", "listingPhotoStatusText", "invalid"),
    { state: "failed", failed_cases: [] });
});
