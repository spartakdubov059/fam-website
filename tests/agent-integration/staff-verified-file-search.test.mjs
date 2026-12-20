import test from "node:test";
import assert from "node:assert/strict";
import { guardedSearch, guardedRelatedTests } from "../../scripts/staff-verified-file-search.mjs";

const index = {
  known: new Set(["scripts/report.mjs", "index.html"]),
  byBase: new Map([["report.mjs", ["scripts/report.mjs"]], ["index.html", ["index.html"]]]),
  documents: [{ path: "scripts/report.mjs" }, { path: "index.html" }],
};
test("an explicitly named missing file is absent in the snapshot", () => {
  const r = guardedSearch("Update scripts/missing.mjs", index);
  assert.equal(r.status, "not_found");
  assert.equal(r.reason, "named_path_absent_in_snapshot");
  assert.deepEqual(r.files, []);
});
test("exact paths are verified and creation or multiple files require review", () => {
  assert.equal(guardedSearch("Update scripts/report.mjs", index).files[0].path, "scripts/report.mjs");
  assert.equal(guardedSearch("Add a new script scripts/report.mjs", index).status, "manual_review");
  assert.equal(guardedSearch("Add a new migration", index).status, "manual_review");
  assert.equal(guardedSearch("Создай новый модуль", index).status, "manual_review");
  assert.equal(guardedSearch("Update index.html and scripts/report.mjs", index).status, "manual_review");
});
test("indirect imports retain the chain and unknown tests remain visible", () => {
  const graph = new Map([
    ["tests/a.test.mjs", new Map([["scripts/a.mjs", "import"]])],
    ["scripts/a.mjs", new Map([["scripts/b.mjs", "import"]])],
    ["scripts/b.mjs", new Map([["scripts/a.mjs", "import"]])],
  ]);
  const r = guardedRelatedTests(["scripts/b.mjs"], { graph, testFiles: ["tests/a.test.mjs", "tests/unknown.test.mjs"] });
  assert.equal(r.linked[0].relation, "indirect");
  assert.equal(r.linked[0].evidence.length, 2);
  assert.deepEqual(r.unverified, ["tests/unknown.test.mjs"]);
  assert.equal(r.mandatory_ci_unchanged, true);
});

test("named paths followed by sentence punctuation are still checked", () => {
  assert.equal(guardedSearch("Update scripts/missing.mjs.", index).status, "not_found");
  assert.equal(guardedSearch("Update index.html.", index).files[0].path, "index.html");
  assert.notEqual(guardedSearch("Update index.html.backup", index).reason, "exact_tracked_path");
});
test("an explicit format restricts the candidate file types", () => {
  const documents = [
    { path: "winter.css", pathTerms: ["winter", "css"], nameTerms: ["winter", "css"], bodyTerms: ["carousel"] },
    { path: "winter.svg", pathTerms: ["winter", "svg"], nameTerms: ["winter", "svg"], bodyTerms: ["carousel"] },
    { path: "other.js", pathTerms: ["other"], nameTerms: ["other"], bodyTerms: [] },
  ];
  const sample = { documents, known: new Set(documents.map(d => d.path)), byBase: new Map(),
    frequency: new Map([["winter", 2], ["css", 1], ["svg", 1], ["carousel", 2]]) };
  const result = guardedSearch("Update winter carousel CSS", sample);
  assert.equal(result.status, "suggestion");
  assert.equal(result.files[0].path, "winter.css");
});
