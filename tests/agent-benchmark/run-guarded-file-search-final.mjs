import { performance } from "node:perf_hooks";
import { buildGuardedSearch, guardedSearch } from "../../scripts/staff-verified-file-search.mjs";
import { searchFiles } from "../../scripts/staff-file-search.mjs";
import { revision } from "./guarded-file-search-cases.mjs";
import { fresh } from "./guarded-file-search-final-cases.mjs";

const now = () => performance.now();
const ms = start => Math.round((now() - start) * 100) / 100;
let start = now();
const index = buildGuardedSearch(process.cwd(), revision);
const indexMs = ms(start);
for (const c of fresh) {
  if (c.expected && !index.known.has(c.expected)) throw new Error("Missing expected file " + c.id);
  if (c.absent && index.known.has(c.absent)) throw new Error("Expected missing file exists " + c.id);
}
const times = { previous: 0, guard: 0, typed: 0 };
const rows = fresh.map(c => {
  let t = now();
  const previous = searchFiles(c.query, index).slice(0, 1).map(x => x.path);
  times.previous += ms(t);
  t = now();
  const guard = guardedSearch(c.query, index, { typeAware: false });
  times.guard += ms(t);
  t = now();
  const typed = guardedSearch(c.query, index);
  times.typed += ms(t);
  return { id: c.id, expected: c.expected, expected_status: c.status, previous, guard, typed };
});
function score(mode) {
  let correct = 0, hits = 0, misses = 0, falseSuggestions = 0, reviewHints = 0, falseReviewHints = 0;
  let manual = 0, notFound = 0, correctAbstentions = 0;
  for (const row of rows) {
    const status = mode === "previous" ? (row.previous.length ? "suggestion" : "manual_review") : row[mode].status;
    const files = mode === "previous" ? row.previous : row[mode].files.map(x => x.path);
    const review = mode !== "previous" && row[mode].reason === "similar_candidates"
      ? row[mode].evidence.map(x => x.path) : [];
    if (status === "manual_review") manual++;
    if (status === "not_found") notFound++;
    if (row.expected) {
      if (files[0] === row.expected) { correct++; hits++; }
      else misses++;
    } else {
      const accepted = row.expected_status === "manual" ? status === "manual_review"
        : status === "manual_review" || status === "not_found";
      if (accepted && !files.length) { correct++; correctAbstentions++; }
    }
    falseSuggestions += files.filter(p => p !== row.expected).length;
    reviewHints += review.length;
    falseReviewHints += review.filter(p => p !== row.expected).length;
  }
  return { correct, total: rows.length, hits, misses, falseSuggestions, reviewHints, falseReviewHints,
    manual, notFound, correctAbstentions };
}
console.log(JSON.stringify({ revision, index_ms: indexMs, search_ms: times,
  previous: score("previous"), guard: score("guard"), typed: score("typed"), rows }, null, 2));
