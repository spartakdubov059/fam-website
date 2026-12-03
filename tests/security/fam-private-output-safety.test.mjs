import test from "node:test";
import assert from "node:assert/strict";
import { containsPrivateTaskOutput } from "../../scripts/fam-private-output-safety.mjs";

test("heuristic output guard rejects synthetic contacts, credentials and student details", () => {
  for (const value of [
    "contact sample.person@example.org",
    "call +7 999 123-45-67",
    "token ghp_123456789012345678901234567890123456",
    "JWT eyJ12345678901234567890.abcdefghijk.abcdefghijk",
    "Иван Иванов",
    "Дата 12.04.2012",
    "Страница ученика 7А класса",
  ]) assert.equal(containsPrivateTaskOutput(value), true, value);
});

test("heuristic output guard allows a generic technical summary and fails closed on non-text", () => {
  assert.equal(containsPrivateTaskOutput("Исправлена сетка публичной страницы"), false);
  assert.equal(containsPrivateTaskOutput(null), true);
});
