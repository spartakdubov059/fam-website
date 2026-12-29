import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { locateFocusedFunction } from "../../scripts/local-model-focused-patch.mjs";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const range = locateFocusedFunction(html, "listingPhotoStatusText");
assert.ok(range, "expected one unambiguous function");

// Only JSON crosses into the context. This is a behavior test, not a sandbox.
for (const [input, expected] of [
  ["pending", "Фото скрыто до завершения проверки"],
  ["manual_review", "Фото ждёт дополнительной проверки"],
  ["rejected", "Фото не прошло проверку"],
  ["failed", "Фото нужно загрузить повторно"],
  ["toString", ""], ["constructor", ""], ["__proto__", ""], ["unknown", ""],
  [null, ""], [42, ""], [[], ""], [{}, ""],
  [["pending"], ""], [["manual_review"], ""], [["failed"], ""],
]) {
  test("photo status " + JSON.stringify(input), () => {
    const actual = runInNewContext("(" + range.body + ")(JSON.parse(input))",
      { input: JSON.stringify(input) }, { timeout: 500, contextCodeGeneration: { strings: false, wasm: false } });
    assert.equal(actual, expected);
  });
}
