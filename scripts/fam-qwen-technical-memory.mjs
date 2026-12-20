import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const MEMORY_PATH = "docs/FAM_QWEN_TECHNICAL_MEMORY.json";
const MAX_RECORDS = 3;
const MAX_OUTPUT_CHARS = 4200;
const MAX_RECORD_CHARS = 1100;

function safeText(value, maxLength) {
  return typeof value === "string" && value.length <= maxLength && value.trim().length > 0;
}

function loadRecords(path = resolve(MEMORY_PATH)) {
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (parsed?.schema_version !== 1 || !Array.isArray(parsed.records) || parsed.records.length > 40) {
    throw new Error("Qwen technical memory has an unsupported schema.");
  }
  for (const record of parsed.records) {
    if (!safeText(record.id, 80) || !safeText(record.category, 60) ||
        !safeText(record.status, 60) || !safeText(record.summary, MAX_RECORD_CHARS) ||
        !Array.isArray(record.tags) || record.tags.length > 24 ||
        record.tags.some((tag) => !safeText(tag, 48)) ||
        !Array.isArray(record.evidence) || record.evidence.length < 1 || record.evidence.length > 8 ||
        record.evidence.some((item) => !safeText(item, 180)) ||
        !/^[a-f0-9]{40}$/.test(record.verified_at_revision || "")) {
      throw new Error("Qwen technical memory contains an invalid record.");
    }
  }
  return parsed.records;
}

function normalize(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function selectQwenTechnicalMemory(task, { path, maxRecords = MAX_RECORDS } = {}) {
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_RECORDS) {
    throw new Error("Qwen memory selection limit is invalid.");
  }
  const tokens = new Set(normalize(task).split(/\s+/).filter((token) => token.length >= 4 || ["ai", "qa", "ui"].includes(token)));
  const records = loadRecords(path);
  const ranked = records.map((record, index) => {
    const matches = record.tags.reduce((count, tag) => count + (tokens.has(normalize(tag)) ? 1 : 0), 0);
    const always = record.category === "architecture" ? 1 : 0;
    return { record, index, score: matches * 10 + always };
  }).filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, maxRecords)
    .map(({ record }) => record);

  if (ranked.length === 0) return "";
  const header = "Подборка технической памяти (подсказки; проверь актуальные исходники и статусы PR):";
  const blocks = [];
  let output = header;
  for (const record of ranked) {
    const block = [
      `[${record.category}; ${record.status}; revision ${record.verified_at_revision}] ${record.id}`,
      record.summary,
      `Проверить: ${record.evidence.join(", ")}`,
    ].join("\n");
    if (output.length + block.length + 2 > MAX_OUTPUT_CHARS) continue;
    blocks.push(block);
    output += `\n\n${block}`;
  }
  return blocks.length ? output : "";
}

export const QWEN_TECHNICAL_MEMORY_LIMITS = Object.freeze({
  maxRecords: MAX_RECORDS,
  maxOutputChars: MAX_OUTPUT_CHARS,
  maxRecordChars: MAX_RECORD_CHARS,
});
