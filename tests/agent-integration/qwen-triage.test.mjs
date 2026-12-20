import test from "node:test";
import assert from "node:assert/strict";
import { triageCatalog, searchTriage } from "../../scripts/qwen-triage.mjs";
import { cases } from "../agent-benchmark/triage-cases.mjs";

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
