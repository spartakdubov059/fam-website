// FAM_TARGET: index.html
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
const target = "index.html";
const name = "listingPhotoStatusText";
const vectors = [{"args":["toString"],"expected":""},{"args":["constructor"],"expected":""},{"args":["__proto__"],"expected":""},{"args":["unknown"],"expected":""},{"args":["pending"],"expected":"Фото скрыто до завершения проверки"},{"args":["manual_review"],"expected":"Фото ждёт дополнительной проверки"},{"args":["rejected"],"expected":"Фото не прошло проверку"},{"args":["failed"],"expected":"Фото нужно загрузить повторно"}];
const source = readFileSync(new URL("../../" + target, import.meta.url), "utf8");
const marker = "  function " + name + "(status) {";
const start = source.indexOf(marker);
assert.ok(start >= 0 && source.indexOf(marker, start + marker.length) < 0, "unique function boundary missing");
const end = source.indexOf("\n  }", start);
assert.ok(end > start && end - start < 2000, "function boundary missing");
const fnSource = source.slice(start, end + 4);
for (const [i, vector] of vectors.entries()) {
  test("focused case " + i, () => {
    let actual;
    try { actual = runInNewContext("(" + fnSource + ")(...JSON.parse(input))", { input: JSON.stringify(vector.args) }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } }); }
    catch (error) {
      if (error?.name === "TypeError") assert.fail("function throws TypeError for supported input");
      throw error;
    }
    assert.strictEqual(actual, vector.expected);
  });
}
