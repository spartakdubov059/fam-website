import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import { buildFunctionIndex, rankFunctions, improvedDecision } from "../../scripts/qwen-function-search.mjs";
import { buildFileSearch, searchFiles, relatedTests } from "../../scripts/staff-file-search.mjs";
import { revision, development, holdout, testLabels } from "./file-search-cases.mjs";

const now = () => performance.now();
const ms = start => Math.round((now() - start) * 100) / 100;
const root = process.cwd();
const paths = new Set(execFileSync("git", ["ls-tree", "-r", "--name-only", revision]).toString().trim().split("\n"));
for (const c of [...development, ...holdout]) {
  if (c.expected && !paths.has(c.expected)) throw new Error("Missing expected path " + c.id);
  if (c.absent && paths.has(c.absent)) throw new Error("Absent target exists " + c.id);
}
for (const row of testLabels) {
  if (!paths.has(row.file) || row.tests.some(t => !paths.has(t))) throw new Error("Invalid test label.");
}
let start = now();
const functions = buildFunctionIndex(root, revision);
const functionIndexMs = ms(start);
const byId = new Map(functions.map(f => [f.id, f.path]));
start = now();
const index = buildFileSearch(root, revision);
const fileIndexMs = ms(start);

function evaluate(cases) {
  let oldMs = 0, newMs = 0;
  const rows = cases.map(c => {
    let t = now();
    const id = improvedDecision(rankFunctions(c.query, functions));
    const previous = id ? byId.get(id) : null;
    oldMs += ms(t);
    t = now();
    const suggestions = searchFiles(c.query, index);
    newMs += ms(t);
    return { id: c.id, expected: c.expected, previous, suggestions };
  });
  const result = mode => {
    let first = 0, covered = 0, falseSuggestions = 0, misses = 0, rescue = 0, extraReview = 0, suggestions = 0;
    for (const row of rows) {
      const files = mode === "old" ? (row.previous ? [row.previous] : [])
        : row.suggestions.slice(0, mode === "one" ? 1 : 2).map(s => s.path);
      const hit = !!row.expected && files.includes(row.expected);
      if (row.expected ? files[0] === row.expected : !files.length) first++;
      if (row.expected ? hit : !files.length) covered++;
      if (row.expected && !hit) misses++;
      if (row.expected && hit && files[0] !== row.expected) rescue++;
      if (files.length > 1 && files[0] === row.expected) extraReview++;
      falseSuggestions += files.filter(f => f !== row.expected).length;
      suggestions += files.length;
    }
    return { first, covered, falseSuggestions, misses, rescue, extraReview, suggestions, total: rows.length };
  };
  return { previous_ms: Math.round(oldMs * 100) / 100, new_ms: Math.round(newMs * 100) / 100,
    previous: result("old"), new_first: result("one"), new_two: result("two"), rows };
}
const testResults = testLabels.map(({ file, tests }) => {
  const links = relatedTests([file], index);
  const found = new Set(links.linked.map(t => t.path));
  // A simple previous-style filename search is the test baseline.
  const stem = file.split("/").at(-1).replace(/\.[^.]+$/, "");
  const old = index.testFiles.filter(p => p.split("/").at(-1).includes(stem));
  return { file, expected: tests, previous_found: tests.filter(t => old.includes(t)).length,
    linked_found: tests.filter(t => found.has(t)).length,
    unverified_extra: [...found].filter(t => !tests.includes(t)),
    unverified_count: links.unverified.length };
});
const report = { revision, functionIndexMs, fileIndexMs, indexed_files: index.documents.length,
  test_related_files: index.testFiles.length, development: evaluate(development), holdout: evaluate(holdout),
  test_search: { labels: testLabels.reduce((n, r) => n + r.tests.length, 0), rows: testResults },
  limitations: ["Historical labels set by Codex, no independent human review.", "Extra linked tests are unreviewed.",
    "No developer review time measured. Queries and related tasks are correlated."] };
console.log(JSON.stringify(report, null, 2));
