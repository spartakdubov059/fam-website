import { performance } from "node:perf_hooks";
import { triageCatalog, searchTriage, modelTriage } from "../../scripts/qwen-triage.mjs";
import { createRequestBudget } from "../../scripts/local-model-budget.mjs";
import { cases } from "./triage-cases.mjs";

const catalogs = Object.fromEntries(["code", "test", "error"].map(role => [role, triageCatalog(role)]));
for (const item of cases) {
  if (!catalogs[item.role].some(candidate => candidate.id === item.expected)) {
    throw new Error("Missing expected candidate for " + item.id);
  }
}
const budget = createRequestBudget({ maxRequests: 2, maxElapsedMs: 12 * 60 * 1000 });
for (const split of process.env.FAM_TRIAGE_EXTRA === "1" ? ["extra"] : ["dev", "holdout"]) {
  const batch = cases.filter(item => item.split === split);
  const baseline = {};
  const baselineMs = {};
  for (const role of ["code", "test", "error"]) {
    const start = performance.now();
    for (const item of batch.filter(item => item.role === role)) {
      baseline[item.id] = searchTriage(item.query, catalogs[role]);
    }
    baselineMs[role] = Math.round((performance.now() - start) * 1000) / 1000;
  }
  let answers = null, error = "";
  const start = performance.now();
  if (process.env.FAM_TRIAGE_MODEL) {
    try { answers = await modelTriage(batch, catalogs, { model: process.env.FAM_TRIAGE_MODEL, budget }); }
    catch (failure) { error = String(failure.message).slice(0, 500); }
  }
  const modelMs = Math.round(performance.now() - start);
  const scores = {};
  for (const role of ["code", "test", "error"]) {
    const subset = batch.filter(item => item.role === role);
    scores[role] = {
      total: subset.length,
      search: subset.filter(item => baseline[item.id] === item.expected).length,
      model: answers ? subset.filter(item => answers[item.id] === item.expected).length : null,
      model_only: answers ? subset.filter(item => answers[item.id] === item.expected && baseline[item.id] !== item.expected).length : null,
      search_only: answers ? subset.filter(item => baseline[item.id] === item.expected && answers[item.id] !== item.expected).length : null,
      search_ms: baselineMs[role],
    };
  }
  console.log("FAM_TRIAGE " + JSON.stringify({ split, scores, model_ms: modelMs,
    error, predictions: batch.map(item => ({
      id: item.id, expected: item.expected, search: baseline[item.id], model: answers?.[item.id] || null,
    })) }));
}
console.log("FAM_TRIAGE_BUDGET " + JSON.stringify(budget.metrics()));
