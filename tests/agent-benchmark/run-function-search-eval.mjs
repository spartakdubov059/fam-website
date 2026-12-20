import { performance } from "node:perf_hooks";
import { cases } from "./function-search-history.mjs";
import { buildFunctionIndex, rankFunctions, ordinaryDecision, improvedDecision, selectWithQwen } from "../../scripts/qwen-function-search.mjs";
import { createRequestBudget } from "../../scripts/local-model-budget.mjs";

const model = process.argv.includes("--model");
const elapsed = start => Math.round((performance.now() - start) * 100) / 100;
const init = performance.now();
const revision = "7644b8e5680b12c3c5268d264c1f7fe80d982404";
const index = buildFunctionIndex(process.cwd(), revision);
const indexMs = elapsed(init);
const byId = new Map(index.map(item => [item.id, item]));
const labels = Object.fromEntries(cases.map(c => {
  if (!c.name) return [c.id, null];
  const matches = index.filter(x => x.path === c.path && x.name === c.name);
  if (matches.length !== 1) throw new Error("Ambiguous or missing label " + c.id);
  return [c.id, matches[0].id];
}));
const times = { ordinary: 0, improved: 0, model: null, hybrid_model: null };
const ordinary = {}, improved = {}, hybrid = {}, qwen = {}, candidates = {}, fallback = [];
for (const c of cases) {
  let start = performance.now();
  const decision = ordinaryDecision(rankFunctions(c.query, index, "ordinary"));
  times.ordinary += elapsed(start);
  ordinary[c.id] = decision.id;
  start = performance.now();
  const ranked = rankFunctions(c.query, index);
  improved[c.id] = improvedDecision(ranked);
  candidates[c.id] = ranked.slice(0, 6);
  times.improved += elapsed(start);
  if (decision.fallback) fallback.push(c.id);
  else hybrid[c.id] = decision.id;
}
const budget = createRequestBudget({ maxRequests: 2, maxElapsedMs: 480000 });
const errors = {};
const queries = cases.map(({ id, query }) => ({ id, query }));
if (model) {
  let start = performance.now();
  try { Object.assign(qwen, await selectWithQwen(queries, candidates, budget)); }
  catch (error) { errors.model = String(error.message).slice(0, 200); }
  times.model = elapsed(start);
  if (fallback.length) {
    start = performance.now();
    try { Object.assign(hybrid, await selectWithQwen(queries.filter(q => fallback.includes(q.id)), candidates, budget)); }
    catch (error) { errors.hybrid = String(error.message).slice(0, 200); }
    times.hybrid_model = elapsed(start);
  }
}
function score(answers) {
  let correct = 0, truePositive = 0, falsePositive = 0, misses = 0, unconfirmed = 0, noMatchCorrect = 0;
  const rows = [];
  const start = performance.now();
  for (const c of cases) {
    const expected = labels[c.id], found = answers[c.id];
    const verified = found === null || (typeof found === "string" && byId.has(found));
    const ok = verified && found === expected;
    if (ok) correct++;
    if (ok && expected) truePositive++;
    if (ok && !expected) noMatchCorrect++;
    if (!verified) unconfirmed++;
    if (verified && found && found !== expected) falsePositive++;
    if (expected && !ok) misses++;
    rows.push({ id: c.id, expected, found: verified ? found : "unconfirmed", correct: ok });
  }
  return { correct, total: cases.length, accuracy: correct / cases.length,
    precision: truePositive + falsePositive ? truePositive / (truePositive + falsePositive) : null,
    truePositive, falsePositive, misses, noMatchCorrect, unconfirmed, verification_ms: elapsed(start), rows };
}
const report = { revision, indexed_functions: index.length,
  cases: cases.length, index_ms: indexMs, search_ms: times, fallback: fallback.length,
  fallback_ids: fallback, requests: budget.metrics().requests, errors,
  retrieval_recall: cases.filter(c => labels[c.id] && candidates[c.id].some(r => r.item.id === labels[c.id])).length + "/" + cases.filter(c => labels[c.id]).length,
  ordinary: score(ordinary), improved: score(improved),
  ...(model ? { qwen: score(qwen), hybrid: score(hybrid) } : {}) };
console.log(JSON.stringify(report, null, 2));
