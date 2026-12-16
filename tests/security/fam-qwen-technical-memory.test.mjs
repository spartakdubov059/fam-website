import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectQwenTechnicalMemory, QWEN_TECHNICAL_MEMORY_LIMITS } from "../../scripts/fam-qwen-technical-memory.mjs";

test("technical memory selects architecture and task-matched evidence within a strict budget", () => {
  const memory = selectQwenTechnicalMemory("Проверь lease retry recovery после ошибки Qwen");
  assert.match(memory, /qwen-agent-boundaries/);
  assert.match(memory, /qwen-cross-run-lease-fence/);
  assert.doesNotMatch(memory, /qwen-benchmark-coverage-gap/);
  assert.ok(memory.length <= QWEN_TECHNICAL_MEMORY_LIMITS.maxOutputChars);
});

test("Russian lease recovery wording selects the matching lifecycle memory", () => {
  const memory = selectQwenTechnicalMemory("Проверь восстановление аренды после сбоя исполнителя");
  assert.match(memory, /qwen-cross-run-lease-fence/);
});

test("technical memory reports QA repair and benchmark limits without asserting success", () => {
  const memory = selectQwenTechnicalMemory("Сравнить benchmark Qwen, улучшить self-correction и QA");
  assert.match(memory, /qwen-qa-repair-gap/);
  assert.match(memory, /qwen-benchmark-coverage-gap/);
  assert.match(memory, /подсказки; проверь актуальные исходники/);
  assert.doesNotMatch(memory, /verified fix.*production/i);
});

test("technical memory refuses malformed, oversized, or unversioned evidence", () => {
  const root = mkdtempSync(join(tmpdir(), "fam-qwen-memory-"));
  try {
    const file = join(root, "memory.json");
    writeFileSync(file, JSON.stringify({ schema_version: 1, records: [{
      id: "bad", category: "x", tags: [], status: "verified", verified_at_revision: "unknown",
      summary: "Unverifiable fact", evidence: ["missing-file.sql"],
    }] }));
    assert.throws(() => selectQwenTechnicalMemory("anything", { path: file }), /invalid record/);
    writeFileSync(file, JSON.stringify({ schema_version: 9, records: [] }));
    assert.throws(() => selectQwenTechnicalMemory("anything", { path: file }), /unsupported schema/);
    assert.throws(() => selectQwenTechnicalMemory("anything", { maxRecords: 9 }), /selection limit/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
