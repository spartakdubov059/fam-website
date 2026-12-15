import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { uniqueValues } from "../../fixtures/qwen-skill-pilot/unique-values.mjs";

test("keeps first-seen unique values without changing types", () => {
  assert.deepEqual(uniqueValues(["a", "b", "a", 1, 1, null]), ["a", "b", 1, null]);
});

test("uses a Set instead of repeated linear membership scans", () => {
  const source = readFileSync(new URL("../../fixtures/qwen-skill-pilot/unique-values.mjs", import.meta.url), "utf8");
  assert.match(source, /new Set\s*\(/);
  assert.doesNotMatch(source, /\.includes\s*\(/);
});
