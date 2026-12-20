import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { triageCatalog, searchTriage, modelTriage } from "./qwen-triage.mjs";
import { rankFunctions, improvedDecision, outsideFunctionScope } from "./qwen-function-search.mjs";
import { createRequestBudget } from "./local-model-budget.mjs";

const args = process.argv.slice(2);
const useModel = args[0] === "--model";
if (useModel) args.shift();
const query = args.join(" ").trim();
if (!query || query.length > 1000) {
  console.error("Usage: node scripts/qwen-find-function.mjs [--model] <query>");
  process.exitCode = 1;
} else {
  const start = performance.now();
  const catalog = triageCatalog("code");
  const search = searchTriage(query, catalog);
  const ranked = rankFunctions(query, catalog.map(item => ({
    ...item, name: item.id, body: item.text,
  })));
  const outsideScope = outsideFunctionScope(query);
  let selected = outsideScope ? null : improvedDecision(ranked), modelError = "", modelMs = 0;
  let modelUsed = false;
  if (useModel && !outsideScope) {
    const modelStart = performance.now();
    try {
      const answers = await modelTriage([{ id: "request", role: "code", query }],
        { code: catalog }, {
          model: "Qwen2.5-Coder-7B-Q4_K_M",
          budget: createRequestBudget({ maxRequests: 1, maxElapsedMs: 4 * 60 * 1000 }),
        });
      selected = answers.request;
      modelUsed = true;
    } catch (error) {
      selected = null;
      modelError = String(error.message).slice(0, 300);
    }
    modelMs = Math.round(performance.now() - modelStart);
  }
  // The model's fixed catalog cannot express "none". Require source-term support
  // before exposing a suggestion, including when the model returned a valid ID.
  if (!ranked.some(row => row.item.id === selected && row.matched >= 2 && row.score >= 5)) {
    selected = null;
  }
  const candidate = catalog.find(item => item.id === selected);
  if (!candidate) {
    console.log(JSON.stringify({ status: "uncertain", function: null, path: null, line: null,
      model_used: modelUsed, model_error: modelError || undefined,
      total_ms: Math.round(performance.now() - start) }, null, 2));
    process.exit(0);
  }
  const source = readFileSync(resolve(candidate.path), "utf8");
  const declaration = new RegExp("^[ \\t]*(?:export )?function\\s+" + candidate.id + "\\s*\\(", "m");
  const match = declaration.exec(source);
  if (!match) throw new Error("Function no longer exists in source.");
  const line = source.slice(0, match.index).split("\n").length;
  console.log(JSON.stringify({
    status: "suggestion", function: candidate.id, path: candidate.path, line,
    search, model_used: modelUsed, model_error: modelError || undefined,
    model_ms: modelMs, total_ms: Math.round(performance.now() - start),
  }, null, 2));
}
