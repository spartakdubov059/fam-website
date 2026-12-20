import test from "node:test";
import assert from "node:assert/strict";
import { findTestLinks, relatedTests, searchFiles } from "../../scripts/staff-file-search.mjs";

test("test links distinguish imports, references and unknowns", () => {
  const known = new Set(["scripts/a.mjs", "index.html", "tests/a.test.mjs"]);
  const links = findTestLinks(new Map([["tests/a.test.mjs",
    'import { a } from "../scripts/a.mjs"; readFileSync(new URL("../index.html", import.meta.url)); import "node:fs";'
  ]]), known);
  assert.equal(links.get("tests/a.test.mjs").get("scripts/a.mjs"), "import");
  assert.equal(links.get("tests/a.test.mjs").get("index.html"), "reference");
  const result = relatedTests(["scripts/a.mjs"], { links, testFiles: ["tests/a.test.mjs", "tests/unknown.test.mjs"] });
  assert.equal(result.linked.length, 1);
  assert.deepEqual(result.unverified, ["tests/unknown.test.mjs"]);
  assert.equal(result.mandatory_ci_unchanged, true);
});
test("no evidence produces uncertainty and no suggestions", () => {
  const index = { documents: [{ path: "scripts/a.mjs", pathTerms: ["alpha"], nameTerms: [], bodyTerms: [] }],
    frequency: new Map([["alpha", 1]]) };
  assert.deepEqual(searchFiles("unknown bananas", index), []);
});
test("suggestions explain matched terms and are limited to two files", () => {
  const index = {
    documents: [{ path: "manifest.webmanifest", pathTerms: ["manifest", "installation"], nameTerms: ["manifest"], bodyTerms: [] },
      { path: "other.js", pathTerms: [], nameTerms: [], bodyTerms: [] },
      { path: "another.js", pathTerms: [], nameTerms: [], bodyTerms: [] }],
    frequency: new Map([["manifest", 1], ["installation", 1]]),
  };
  const result = searchFiles("manifest installation", index);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].evidence, [
    { term: "manifest", in: "filename" }, { term: "installation", in: "path_or_type" },
  ]);
});
