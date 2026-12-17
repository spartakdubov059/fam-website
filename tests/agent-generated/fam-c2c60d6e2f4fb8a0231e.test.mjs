// FAM_TARGET: index.html
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const target = "index.html";
const name = "listingPhotoStatusText";
const vectors = [{"args":["toString"],"expected":""},{"args":["constructor"],"expected":""},{"args":["__proto__"],"expected":""},{"args":["unknown"],"expected":""},{"args":["pending"],"expected":"Фото скрыто до завершения проверки"},{"args":["manual_review"],"expected":"Фото ждёт дополнительной проверки"},{"args":["rejected"],"expected":"Фото не прошло проверку"},{"args":["failed"],"expected":"Фото нужно загрузить повторно"}];
const lines = readFileSync(new URL("../../" + target, import.meta.url), "utf8").split(/\r?\n/);
const start = lines.findIndex(line => line.trimStart().startsWith("function " + name + "("));
assert.ok(start >= 0, "function missing");
const indent = lines[start].match(/^\s*/)[0];
const end = lines.findIndex((line, i) => i > start && line === indent + "}");
assert.ok(end > start, "function boundary missing");
const fnSource = lines.slice(start, end + 1).join("\n");
for (const [i, vector] of vectors.entries()) {
  test("focused case " + i, () => assert.strictEqual(runInNewContext("(" + fnSource + ")(...args)", { args: vector.args }, { timeout: 1000 }), vector.expected));
}
