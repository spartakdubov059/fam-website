import { performance } from "node:perf_hooks";
import { buildFunctionIndex, rankFunctions, improvedDecision, outsideFunctionScope, selectWithQwen } from "./qwen-function-search.mjs";
import { createRequestBudget } from "./local-model-budget.mjs";

const args = process.argv.slice(2);
const useModel = args[0] === "--model";
if (useModel) args.shift();
const query = args.join(" ").trim();
if (!query || query.length > 1000) {
  console.error("Usage: node scripts/qwen-find-function.mjs [--model] <query>");
  process.exitCode = 1;
} else {
  const started = performance.now();
  const index = buildFunctionIndex();
  const ranked = rankFunctions(query, index);
  const outsideScope = outsideFunctionScope(query);
  let id = outsideScope ? null : improvedDecision(ranked), error = null;
  const budget = createRequestBudget({ maxRequests: 1, maxElapsedMs: 240000 });
  if (useModel && !outsideScope) {
    try {
      const result = await selectWithQwen([{ id: "request", query }], { request: ranked.slice(0, 6) }, budget);
      id = result.request;
    } catch (failure) {
      id = null;
      error = String(failure.message).slice(0, 200);
    }
  }
  const candidate = index.find(item => item.id === id);
  console.log(JSON.stringify({
    status: candidate ? "suggestion" : "uncertain",
    function: candidate?.name ?? null, path: candidate?.path ?? null, line: candidate?.line ?? null,
    model_used: useModel && !outsideScope && !error, model_error: error || undefined,
    requests: budget.metrics().requests, total_ms: Math.round(performance.now() - started),
  }, null, 2));
}
