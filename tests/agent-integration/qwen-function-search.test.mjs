import test from "node:test";
import assert from "node:assert/strict";
import { buildFunctionIndex, rankFunctions, ordinaryDecision, improvedDecision, outsideFunctionScope, validateSelection } from "../../scripts/qwen-function-search.mjs";

const index = [
  { id: "a", name: "createRequestBudget", path: "scripts/budget.mjs", body: "requests elapsed limit" },
  { id: "b", name: "renderReport", path: "scripts/report.mjs", body: "markdown summary" },
];

test("ordinary search delegates weak and tied results", () => {
  assert.equal(ordinaryDecision(rankFunctions("unknown artwork", index, "ordinary")).fallback, true);
  assert.equal(ordinaryDecision([{ score: 2, item: index[0] }, { score: 2, item: index[1] }]).fallback, true);
  assert.equal(ordinaryDecision([{ score: 3, item: index[0] }, { score: 2, item: index[1] }]).fallback, false);
});
test("weak search is uncertain and unknown selections cannot be returned", () => {
  assert.equal(improvedDecision(rankFunctions("unknown artwork", index)), null);
  const candidates = rankFunctions("request budget", index);
  assert.equal(validateSelection("none", candidates), null);
  assert.equal(validateSelection("a", candidates), "a");
  assert.throws(() => validateSelection("inventedFunction", candidates));
});
test("indexed functions have unique source locations", () => {
  const actual = buildFunctionIndex();
  assert.ok(actual.length > 100);
  assert.equal(new Set(actual.map(item => item.id)).size, actual.length);
  assert.ok(actual.some(item => item.path === "index.html" && item.name === "timeAgo"));
});

test("explicit non-function artifact requests remain uncertain", () => {
  assert.equal(outsideFunctionScope("Update the SQL migration"), true);
  assert.equal(outsideFunctionScope("Update vector artwork"), true);
  assert.equal(outsideFunctionScope("Find the timestamp formatter"), false);
});
