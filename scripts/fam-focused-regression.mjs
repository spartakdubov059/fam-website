import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { locateFocusedFunction } from "./local-model-focused-patch.mjs";

function validTarget(path) {
  return typeof path === "string" && (path === "index.html" ||
    /^js\/[A-Za-z0-9_./-]+\.m?js$/.test(path) && !path.split("/").includes(".."));
}

function primitive(value) {
  return value === null || typeof value === "boolean" ||
    typeof value === "string" && value.length <= 500 ||
    typeof value === "number" && Number.isFinite(value);
}

// Flat arrays cover accidental coercion without accepting arbitrary objects.
function argument(value) {
  return primitive(value) || Array.isArray(value) && value.length <= 4 && value.every(primitive);
}

// Duplicate inputs can inflate coverage or demand contradictory outputs.
function parseVectors(cases) {
  if (!Array.isArray(cases) || cases.length < 1 || cases.length > 12) return null;
  const seen = new Set();
  try {
    return cases.map(item => {
      if (typeof item?.args_json !== "string" || typeof item?.expected_json !== "string" ||
          item.args_json.length > 1000 || item.expected_json.length > 1000) throw new Error();
      const args = JSON.parse(item.args_json), expected = JSON.parse(item.expected_json);
      if (!Array.isArray(args) || args.length > 8 || !args.every(argument) || !primitive(expected)) throw new Error();
      const key = JSON.stringify(args);
      if (seen.has(key)) throw new Error();
      seen.add(key);
      return { args, expected };
    });
  } catch { return null; }
}

// Run only the existing function and JSON vectors in a separate process with
// no inherited credentials. The independent QA job still verifies the patch.
function evaluateFocusedVectors(source, name, cases, diagnostics = false) {
  const range = locateFocusedFunction(source, name);
  if (!range || !Array.isArray(cases) || cases.length < 1 || cases.length > 12) return "unsupported";
  const vectors = parseVectors(cases);
  if (!vectors) return "invalid_vectors";
  const program = `
    import { readFileSync } from 'node:fs';
    import { runInNewContext } from 'node:vm';
    import { isDeepStrictEqual } from 'node:util';
    const { body, vectors } = JSON.parse(readFileSync(0, 'utf8'));
    const failed = [];
    for (const [index, { args, expected }] of vectors.entries()) {
      let actual;
      try {
        actual = runInNewContext('(' + body + ')(...JSON.parse(input))',
          { input: JSON.stringify(args) }, { timeout: 500, contextCodeGeneration: { strings: false, wasm: false } });
      } catch (error) {
        // A TypeError from a supported input can demonstrate the defect.
        // Missing dependencies and timeouts remain unsupported.
        if (error?.name === 'TypeError') { failed.push(index); continue; }
        throw error;
      }
      // Expected values are JSON primitives. A function or object is therefore
      // a valid mismatch, including inherited Object.prototype properties.
      if (actual !== null && !['string','number','boolean','undefined'].includes(typeof actual)) {
        failed.push(index);
        continue;
      }
      if (!isDeepStrictEqual(actual, expected)) failed.push(index);
    }
    process.stdout.write(JSON.stringify(failed));
    process.exit(failed.length ? 0 : 3);
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
    input: JSON.stringify({ body: range.body, vectors }), env: { PATH: process.env.PATH || "" },
    encoding: "utf8", timeout: 7000, maxBuffer: 64 * 1024,
  });
  if (result.error || result.signal || ![0, 3].includes(result.status)) return diagnostics ? null : "unsupported";
  if (diagnostics) {
    try {
      const failed = JSON.parse(result.stdout);
      return Array.isArray(failed) && failed.every(i => Number.isInteger(i) && i >= 0 && i < vectors.length)
        ? failed : null;
    } catch { return null; }
  }
  return result.status === 0 ? "distinguishes" : "no_difference";
}

export function checkFocusedRegressionBaseline(source, name, cases) {
  return evaluateFocusedVectors(source, name, cases);
}

export function checkFocusedRegressionCandidate(source, name, cases) {
  const result = evaluateFocusedVectors(source, name, cases, true);
  return Array.isArray(result) ? result : null;
}

// Reviewed synthetic behavior contract. The model cannot change these expectations.
export function reviewedFocusedCases(target, name) {
  if (target !== "index.html" || name !== "listingPhotoStatusText") return null;
  return [
    ["toString", ""], ["constructor", ""], ["__proto__", ""], ["unknown", ""],
    ["pending", "Фото скрыто до завершения проверки"],
    ["manual_review", "Фото ждёт дополнительной проверки"],
    ["rejected", "Фото не прошло проверку"], ["failed", "Фото нужно загрузить повторно"],
  ].map(([arg, expected]) => ({ args_json: JSON.stringify([arg]), expected_json: JSON.stringify(expected) }));
}

function renderFocusedRegression(target, name, vectors) {
  return [
    "// FAM_TARGET: " + target,
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import { readFileSync } from "node:fs";',
    'import { runInNewContext } from "node:vm";',
    'import { locateFocusedFunction } from "../../scripts/local-model-focused-patch.mjs";',
    "const target = " + JSON.stringify(target) + ";",
    "const name = " + JSON.stringify(name) + ";",
    "const vectors = " + JSON.stringify(vectors) + ";",
    'const source = readFileSync(new URL("../../" + target, import.meta.url), "utf8");',
    'const range = locateFocusedFunction(source, name);',
    'assert.ok(range, "unique function boundary missing");',
    'const fnSource = range.body;',
    'for (const [i, vector] of vectors.entries()) {',
    '  test("focused case " + i, () => {',
    '    let actual;',
    '    try { actual = runInNewContext("(" + fnSource + ")(...JSON.parse(input))", { input: JSON.stringify(vector.args) }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } }); }',
    '    catch (error) {',
    '      if (error?.name === "TypeError") assert.fail("function throws TypeError for supported input");',
    '      throw error;',
    '    }',
    '    assert.strictEqual(actual, vector.expected);',
    '  });',
    '}',
    "",
  ].join("\n");
}

// The model supplies JSON test vectors only. All executable test code and
// filesystem paths are generated by this trusted module.
export function buildFocusedRegression(target, patch, name, cases) {
  if (!validTarget(target) || !/^[A-Za-z_$][\w$]{0,80}$/.test(name || "") ||
      !Array.isArray(cases) || cases.length < 1 || cases.length > 12) return null;
  const vectors = parseVectors(cases);
  if (!vectors) return null;
  const id = createHash("sha256").update(target + "\n" + patch).digest("hex").slice(0, 20);
  const path = "tests/agent-generated/fam-" + id + ".test.mjs";
  const body = renderFocusedRegression(target, name, vectors);
  const lines = body.slice(0, -1).split("\n");
  const diff = ["diff --git a/" + path + " b/" + path, "new file mode 100644",
    "--- /dev/null", "+++ b/" + path, "@@ -0,0 +1," + lines.length + " @@",
    ...lines.map(line => "+" + line)].join("\n") + "\n";
  return { path, diff };
}

// Never execute arbitrary code merely because it uses the generated-test
// directory. Reconstruct the exact trusted template from bounded JSON data.
function isCanonicalFocusedRegression(body) {
  if (typeof body !== "string" || body.length > 20_000) return false;
  const targetLine = /^const target = (.+);$/m.exec(body)?.[1];
  const nameLine = /^const name = (.+);$/m.exec(body)?.[1];
  const vectorsLine = /^const vectors = (.+);$/m.exec(body)?.[1];
  try {
    const target = JSON.parse(targetLine), name = JSON.parse(nameLine), vectors = JSON.parse(vectorsLine);
    if (!validTarget(target) || typeof name !== "string" || !/^[A-Za-z_$][\w$]{0,80}$/.test(name) ||
        !Array.isArray(vectors) || vectors.length > 12) return false;
    const parsed = parseVectors(vectors.map(vector => ({
      args_json: JSON.stringify(vector?.args), expected_json: JSON.stringify(vector?.expected),
    })));
    return parsed !== null && body === renderFocusedRegression(target, name, parsed);
  } catch { return false; }
}

// Independent, reviewed behavior contracts are maintained outside model output.
// A generated test for a covered function may not omit or rewrite its cases.
export function reviewedContractForGenerated(body) {
  if (!isCanonicalFocusedRegression(body)) throw new Error("untrusted_generated_test_template");
  const target = JSON.parse(/^const target = (.+);$/m.exec(body)[1]);
  const name = JSON.parse(/^const name = (.+);$/m.exec(body)[1]);
  const vectors = JSON.parse(/^const vectors = (.+);$/m.exec(body)[1]);
  const reviewed = reviewedFocusedCases(target, name);
  if (!reviewed) return [];
  const expected = reviewed.map(item => ({
    args: JSON.parse(item.args_json), expected: JSON.parse(item.expected_json),
  }));
  if (JSON.stringify(vectors) !== JSON.stringify(expected)) throw new Error("reviewed_contract_mismatch");
  return ["tests/integration/listing-photo-status-contract.test.mjs"];
}

// Run the new test against an isolated copy of the original target first.
// An assertion failure is required. Startup errors do not establish coverage.
export function verifyRegressionBaseline(testPath, root = process.cwd()) {
  if (!/^tests\/agent-generated\/fam-[a-f0-9]{20}\.test\.mjs$/.test(testPath)) {
    throw new Error("invalid_generated_test_path");
  }
  const body = readFileSync(resolve(root, testPath), "utf8");
  reviewedContractForGenerated(body);
  const target = /^\/\/ FAM_TARGET: (.+)$/m.exec(body)?.[1];
  if (!validTarget(target)) throw new Error("invalid_generated_test_target");
  const original = execFileSync("git", ["show", "HEAD:" + target], { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const dir = mkdtempSync(join(tmpdir(), "fam-regression-baseline-"));
  const locator = readFileSync(new URL("./local-model-focused-patch.mjs", import.meta.url), "utf8");
  for (const [path, content] of [[target, original], [testPath, body], ["scripts/local-model-focused-patch.mjs", locator]]) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const result = spawnSync(process.execPath, ["--test", join(dir, testPath)], {
    cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: "utf8",
    timeout: 15000, maxBuffer: 256 * 1024,
  });
  const output = (result.stdout || "") + (result.stderr || "");
  if (result.error || result.status !== 1 || !/ERR_ASSERTION/.test(output) ||
      /ERR_MODULE_NOT_FOUND|ERR_SCRIPT_EXECUTION_TIMEOUT|SyntaxError|ERR_TEST_FAILURE.*hookFailed/.test(output)) {
    throw new Error("generated_test_does_not_demonstrate_baseline_failure");
  }
}
