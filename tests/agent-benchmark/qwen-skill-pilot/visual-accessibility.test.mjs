import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../../fixtures/qwen-skill-pilot/visual-accessibility.css", import.meta.url), "utf8");
const declarations = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Missing ${selector} style`);
  return Object.fromEntries([...match[1].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map((item) => [item[1], item[2].trim()]));
};
const luminance = (hex) => {
  const channels = hex.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
};

test("button text meets 4.5:1 contrast", () => {
  const style = declarations(".pilot-button");
  const foreground = style.color;
  const background = style["background-color"];
  assert.match(foreground, /^#[0-9a-f]{6}$/i);
  assert.match(background, /^#[0-9a-f]{6}$/i);
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  assert.ok((values[0] + 0.05) / (values[1] + 0.05) >= 4.5);
});

test("keyboard focus has a visible outline", () => {
  const focus = declarations(".pilot-button:focus-visible");
  assert.notEqual(focus.outline, "none");
  assert.match(focus.outline || "", /(?:2|3|4)px\s+solid\s+#[0-9a-f]{6}/i);
});
