import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTopic } from "../../fixtures/qwen-skill-pilot/logic-normalization.mjs";

test("normalizes casing and collapses Unicode whitespace", () => {
  assert.equal(normalizeTopic("  FAM\t  Свои\nрядом  "), "fam свои рядом");
});

test("converts nullish input to an empty string", () => {
  assert.equal(normalizeTopic(null), "");
  assert.equal(normalizeTopic(undefined), "");
});
