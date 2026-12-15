import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const generatedPath = new URL("../../fixtures/qwen-skill-pilot/format-study-label.test.mjs", import.meta.url);

test("generated tests use Node's test runner and strict assertions", () => {
  const source = readFileSync(generatedPath, "utf8");
  assert.match(source, /from ["']node:test["']/);
  assert.match(source, /from ["']node:assert\/strict["']/);
  assert.match(source, /from ["']\.\/format-study-label\.mjs["']/);
});

test("generated tests cover normalized words, empty input and nullish input", () => {
  const source = readFileSync(generatedPath, "utf8");
  assert.match(source, /formatStudyLabel\(["'][^"']*algebra[^"']*geometry[^"']*["']\)\s*,\s*["']Algebra And Geometry["']/i);
  assert.match(source, /formatStudyLabel\(["']["']\)\s*,\s*["']["']/);
  assert.match(source, /formatStudyLabel\(null\)\s*,\s*["']["']/);
});
