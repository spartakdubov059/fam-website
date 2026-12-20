import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { triageCatalog, searchTriage, modelTriage } from "./qwen-triage.mjs";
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
  let selected = search, modelError = "", modelMs = 0;
  if (useModel) {
    const modelStart = performance.now();
    try {
      const answers = await modelTriage([{ id: "request", role: "code", query }],
        { code: catalog }, {
          model: "Qwen2.5-Coder-7B-Q4_K_M",
          budget: createRequestBudget({ maxRequests: 1, maxElapsedMs: 6 * 60 * 1000 }),
        });
      selected = answers.request;
    } catch (error) {
      modelError = String(error.message).slice(0, 300);
    }
    modelMs = Math.round(performance.now() - modelStart);
  }
  const candidate = catalog.find(item => item.id === selected);
  if (!candidate) throw new Error("Selected function is outside the catalog.");
  const source = readFileSync(resolve(candidate.path), "utf8");
  const declaration = new RegExp("^[ \\t]*(?:export )?function\\s+" + candidate.id + "\\s*\\(", "m");
  const match = declaration.exec(source);
  if (!match) throw new Error("Function no longer exists in source.");
  const line = source.slice(0, match.index).split("\n").length;
  console.log(JSON.stringify({
    status: "suggestion", function: candidate.id, path: candidate.path, line,
    search, model_used: useModel && !modelError, model_error: modelError || undefined,
    model_ms: modelMs, total_ms: Math.round(performance.now() - start),
  }, null, 2));
}
