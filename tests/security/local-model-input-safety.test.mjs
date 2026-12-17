import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { redactModelSource, assertSafeModelMessages } from "../../scripts/local-model-input-safety.mjs";

test("source redaction preserves line positions and removes complete key blocks", () => {
  const source = ["const x = 1;", "-----BEGIN PRIVATE KEY-----", "synthetic-key-body",
    "-----END PRIVATE KEY-----", "contact@example.test", "const y = 2;"].join("\n");
  const clean = redactModelSource(source);
  assert.equal(clean.split("\n").length, 6);
  assert.equal(clean.split("\n")[5], "const y = 2;");
  assert.doesNotMatch(clean, /synthetic-key-body|contact@example/);
  assert.doesNotThrow(() => assertSafeModelMessages([{ content: clean }]));
});

test("inference boundary rejects unredacted literals and hidden separators", () => {
  for (const content of ["contact@example.test", "sb_secret_" + "x".repeat(24),
    "ghp_" + "a".repeat(10) + "\u200b" + "b".repeat(12),
    'password = "synthetic-secret-value"', "-----BEGIN PRIVATE KEY-----"]) {
    assert.throws(() => assertSafeModelMessages([{ content }]), /privacy_review_required/);
  }
  assert.throws(() => assertSafeModelMessages([{ content: null }]));
});

test("current policy and sanitized public source remain usable", () => {
  for (const path of [".github/prompts/fam-codex-developer.md", "index.html"]) {
    const source = readFileSync(path, "utf8");
    assert.doesNotThrow(() => assertSafeModelMessages([{ content: redactModelSource(source) }]));
  }
});
