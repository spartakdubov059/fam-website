import test from "node:test";
import assert from "node:assert/strict";
import { triageCatalog, searchTriage } from "../../scripts/qwen-triage.mjs";
import { cases } from "../agent-benchmark/triage-cases.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("catalogs contain the expected real sources for every case", () => {
  for (const role of ["code", "test", "error"]) {
    const catalog = triageCatalog(role);
    assert.equal(new Set(catalog.map(item => item.id)).size, catalog.length);
    for (const item of cases.filter(entry => entry.role === role)) {
      assert.ok(catalog.some(candidate => candidate.id === item.expected), item.id);
    }
  }
});

test("search is deterministic and returns an existing candidate", () => {
  const catalog = [{ id: "one", text: "request timeout" }, { id: "two", text: "parse JSON" }];
  assert.equal(searchTriage("parse JSON", catalog), "two");
  assert.equal(searchTriage("parse JSON", catalog), "two");
  assert.throws(() => triageCatalog("unknown"));
});

test("the command returns a source location without invoking a model by default", () => {
  const output = execFileSync(process.execPath, ["scripts/qwen-find-function.mjs", "timeAgo"], { encoding: "utf8" });
  const result = JSON.parse(output);
  assert.equal(result.function, "timeAgo");
  assert.equal(result.model_used, false);
  assert.match(readFileSync(result.path, "utf8").split("\n")[result.line - 1], /function timeAgo\(/);
});
