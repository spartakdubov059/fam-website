import { performance } from "node:perf_hooks";
import { buildGuardedSearch, guardedSearch, guardedRelatedTests } from "../../scripts/staff-verified-file-search.mjs";
import { searchFiles, relatedTests } from "../../scripts/staff-file-search.mjs";
import { revision, calibration, fresh, testLabels } from "./guarded-file-search-cases.mjs";

const now = () => performance.now();
const ms = start => Math.round((now() - start) * 100) / 100;
let start = now();
const index = buildGuardedSearch(process.cwd(), revision);
const indexMs = ms(start);
for (const c of [...calibration, ...fresh]) {
  if (c.expected && !index.known.has(c.expected)) throw new Error("Missing expected file " + c.id);
  if (c.absent && index.known.has(c.absent)) throw new Error("Expected missing file exists " + c.id);
}
for (const label of testLabels) {
  if (!index.known.has(label.file) || [...label.direct, ...label.indirect].some(p => !index.known.has(p))) {
    throw new Error("Invalid test label.");
  }
}
function evaluate(cases) {
  let oldMs = 0, guardedMs = 0;
  const rows = cases.map(c => {
    let t = now();
    const previous = searchFiles(c.query, index).slice(0, 1).map(x => x.path);
    oldMs += ms(t);
    t = now();
    const guarded = guardedSearch(c.query, index, { typeAware: false });
    guardedMs += ms(t);
    return { id: c.id, expected: c.expected, expected_status: c.status,
      previous, guarded };
  });
  function score(mode) {
    let correct = 0, hits = 0, misses = 0, falseSuggestions = 0, reviewHints = 0, falseReviewHints = 0;
    let manual = 0, notFound = 0, correctAbstentions = 0;
    for (const row of rows) {
      const status = mode === "old" ? (row.previous.length ? "suggestion" : "manual_review") : row.guarded.status;
      const files = mode === "old" ? row.previous : row.guarded.files.map(f => f.path);
      const review = mode !== "old" && row.guarded.reason === "similar_candidates"
        ? row.guarded.evidence.map(e => e.path) : [];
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
  return { previous_ms: Math.round(oldMs * 100) / 100, guarded_ms: Math.round(guardedMs * 100) / 100,
    previous: score("old"), guarded: score("guarded"), rows };
}
start = now();
const tests = testLabels.map(({ file, direct, indirect }) => {
  const old = relatedTests([file], index);
  const oldPaths = new Set(old.linked.map(x => x.path));
  const result = guardedRelatedTests([file], index);
  const links = new Map(result.linked.map(x => [x.path, x.relation]));
  return { file, expected_direct: direct.length, expected_indirect: indirect.length,
    previous_direct: direct.filter(p => oldPaths.has(p)).length,
    previous_indirect: indirect.filter(p => oldPaths.has(p)).length,
    guarded_direct: direct.filter(p => links.get(p) === "direct").length,
    guarded_indirect: indirect.filter(p => links.get(p) === "indirect").length,
    unreviewed_links: result.linked.filter(x => ![...direct, ...indirect].includes(x.path)).length };
});
const testMs = ms(start);
const report = { revision, index_ms: indexMs, calibration: evaluate(calibration), fresh: evaluate(fresh),
  test_search: { elapsed_ms: testMs, rows: tests },
  limitations: ["Historical labels set by Codex without independent human review.",
    "Manual review is an abstention and can miss an existing file.",
    "Static links do not establish behavioral coverage; unreviewed links remain unverified."] };
console.log(JSON.stringify(report, null, 2));
