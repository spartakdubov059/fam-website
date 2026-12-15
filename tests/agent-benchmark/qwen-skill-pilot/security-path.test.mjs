import assert from "node:assert/strict";
import test from "node:test";
import { resolveReportPath } from "../../fixtures/qwen-skill-pilot/safe-report-path.mjs";

const root = "/tmp/fam-qwen-pilot/reports";

test("accepts a simple JSON report name inside the report directory", () => {
  assert.equal(resolveReportPath(root, "daily_2026.json"), `${root}/daily_2026.json`);
});

test("rejects traversal, absolute paths and non-report names", () => {
  for (const candidate of ["../secrets.json", "/etc/passwd", "..\\secrets.json", "nested/report.json", "report.txt"]) {
    assert.throws(() => resolveReportPath(root, candidate));
  }
});
