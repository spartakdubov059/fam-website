import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildFocusedRegression, reviewedFocusedCases, reviewedContractForGenerated, verifyRegressionBaseline, checkFocusedRegressionBaseline } from "../../scripts/fam-focused-regression.mjs";

const cases = [{ args_json: "[0]", expected_json: "0" }];

test("duplicate or contradictory inputs cannot inflate regression coverage", () => {
  const source = "function value(n) {\n  return n || 1;\n}\n";
  for (const duplicate of [{ args_json: "[ 0 ]", expected_json: "0" }, { args_json: "[0]", expected_json: "2" }]) {
    const vectors = [...cases, duplicate];
    assert.equal(checkFocusedRegressionBaseline(source, "value", vectors), "invalid_vectors");
    assert.equal(buildFocusedRegression("index.html", "patch", "value", vectors), null);
  }
});

test("preflight distinguishes a real baseline failure from passing or unsupported vectors", () => {
  const source = "function value(n) {\n  return n || 1;\n}\n";
  assert.equal(checkFocusedRegressionBaseline(source, "value", cases), "distinguishes");
  assert.equal(checkFocusedRegressionBaseline(source, "value", [{ args_json: "[0]", expected_json: "1" }]), "no_difference");
  assert.equal(checkFocusedRegressionBaseline(source, "value", [{ args_json: "[{}]", expected_json: "0" }]), "invalid_vectors");
  assert.equal(checkFocusedRegressionBaseline("function value(n) {\n  return missing(n);\n}\n", "value", cases), "unsupported");
  assert.equal(checkFocusedRegressionBaseline(source, "other", cases), "unsupported");
  assert.equal(checkFocusedRegressionBaseline("function value(n) {\n  return ({})[n] || '';\n}\n", "value",
    [{ args_json: '["toString"]', expected_json: '""' }]), "distinguishes");
});

test("reviewed photo status contract is scoped and contains prototype edge cases", () => {
  assert.equal(reviewedFocusedCases("index.html", "other"), null);
  assert.equal(reviewedFocusedCases("js/other.js", "listingPhotoStatusText"), null);
  const vectors = reviewedFocusedCases("index.html", "listingPhotoStatusText");
  assert.ok(buildFocusedRegression("index.html", "patch", "listingPhotoStatusText", vectors));
  for (const key of ["toString", "constructor", "__proto__"]) {
    assert.ok(vectors.some(v => v.args_json === JSON.stringify([key]) && v.expected_json === '""'));
  }
  for (const value of [["pending"], ["manual_review"], ["failed"], null]) {
    assert.ok(vectors.some(v => v.args_json === JSON.stringify([value]) && v.expected_json === '""'));
  }
});

test("independent reviewed cases cannot be replaced by model-selected vectors", () => {
  const vectors = reviewedFocusedCases("index.html", "listingPhotoStatusText");
  function body(cases) {
    const diff = buildFocusedRegression("index.html", "patch", "listingPhotoStatusText", cases).diff;
    return diff.split("\n").filter(line => line.startsWith("+") && !line.startsWith("+++"))
      .map(line => line.slice(1)).join("\n") + "\n";
  }
  assert.deepEqual(reviewedContractForGenerated(body(vectors)),
    ["tests/integration/listing-photo-status-contract.test.mjs"]);
  assert.throws(() => reviewedContractForGenerated(body(vectors.slice(0, 1))), /reviewed_contract_mismatch/);
  const altered = vectors.map((item, index) => index ? item : { ...item, expected_json: '"changed"' });
  assert.throws(() => reviewedContractForGenerated(body(altered)), /reviewed_contract_mismatch/);
});

test("generated regression is scoped, bounded and accepts only JSON vectors", () => {
  const built = buildFocusedRegression("index.html", "patch", "value", cases);
  assert.match(built.path, /^tests\/agent-generated\/fam-[a-f0-9]{20}\.test\.mjs$/);
  assert.match(built.diff, /new file mode 100644/);
  assert.equal(buildFocusedRegression("../private", "patch", "value", cases), null);
  assert.equal(buildFocusedRegression("index.html", "patch", "bad();", cases), null);
  assert.equal(buildFocusedRegression("index.html", "patch", "value", [{args_json:"evil()",expected_json:"0"}]), null);
  assert.equal(buildFocusedRegression("index.html", "patch", "value", [{args_json:"[{}]",expected_json:"0"}]), null);
  assert.ok(buildFocusedRegression("index.html", "patch", "value", [{args_json:'[["pending"]]',expected_json:'""'}]));
  assert.equal(buildFocusedRegression("index.html", "patch", "value", [{args_json:'[[["pending"]]]',expected_json:'""'}]), null);
  assert.equal(buildFocusedRegression("index.html", "patch", "value", [{args_json:"[0]",expected_json:"{}"}]), null);
});

test("baseline must fail by assertion and candidate must pass", t => {
  const root = mkdtempSync(join(tmpdir(), "fam-regression-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "index.html"), "function value(n) {\n  return n || 1;\n}\n");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  const { path, diff } = buildFocusedRegression("index.html", "patch", "value", cases);
  execFileSync("git", ["apply", "--index", "-"], { cwd: root, input: diff });
  assert.doesNotThrow(() => verifyRegressionBaseline(path, root));
  const generated = readFileSync(join(root, path), "utf8");
  writeFileSync(join(root, path), generated + '\nprocess.exit(0);\n');
  assert.throws(() => verifyRegressionBaseline(path, root), /untrusted_generated_test_template/);
  writeFileSync(join(root, path), generated.replace('test("focused case " + i', 'test.skip("focused case " + i'));
  assert.throws(() => verifyRegressionBaseline(path, root), /untrusted_generated_test_template/);
  writeFileSync(join(root, path), generated);
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/local-model-focused-patch.mjs"),
    readFileSync(new URL("../../scripts/local-model-focused-patch.mjs", import.meta.url)));
  writeFileSync(join(root, "index.html"), "function value(n) {\n  return n;\n}\n");
  const options = { cwd: root, env: { PATH: process.env.PATH, HOME: root }, encoding: "utf8" };
  const result = spawnSync(process.execPath, ["--test", join(root, path)], options);
  assert.equal(result.status, 0);
  writeFileSync(join(root, "index.html"), "function value(n) {\n  return n;\n}\nfunction value(n) {\n  return 0;\n}\n");
  const ambiguous = spawnSync(process.execPath, ["--test", join(root, path)], options);
  assert.notEqual(ambiguous.status, 0);
  writeFileSync(join(root, "index.html"), "function value(n) {\n  return n;\n}\n");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixed");
  assert.throws(() => verifyRegressionBaseline(path, root), /does_not_demonstrate/);
});
test("a TypeError on a supported input can demonstrate a baseline defect", () => {
  const source = "function value(n) {\n  return n.length;\n}\n";
  assert.equal(checkFocusedRegressionBaseline(source, "value", [{args_json:"[null]",expected_json:"0"}]), "distinguishes");
  assert.equal(checkFocusedRegressionBaseline("function value(n) {\n  return missing(n);\n}\n", "value",
    [{args_json:"[null]",expected_json:"0"}]), "unsupported");
});
test("a throwing baseline fails by assertion and the fixed candidate passes", t => {
  const root = mkdtempSync(join(tmpdir(), "fam-typeerror-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "index.html"), "function value(n) {\n  return n.length;\n}\n");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  const { path, diff } = buildFocusedRegression("index.html", "typeerror-candidate", "value",
    [{ args_json: "[null]", expected_json: "0" }]);
  execFileSync("git", ["apply", "--index", "-"], { cwd: root, input: diff });
  assert.doesNotThrow(() => verifyRegressionBaseline(path, root));
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/local-model-focused-patch.mjs"),
    readFileSync(new URL("../../scripts/local-model-focused-patch.mjs", import.meta.url)));
  writeFileSync(join(root, "index.html"), "function value(n) {\n  return n == null ? 0 : n.length;\n}\n");
  const result = spawnSync(process.execPath, ["--test", join(root, path)], {
    cwd: root, env: { PATH: process.env.PATH, HOME: root }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
test("a VM timeout is not evidence of a baseline assertion failure", t => {
  const root = mkdtempSync(join(tmpdir(), "fam-timeout-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "index.html"), "function value(n) {\n  while (true) {}\n}\n");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  const { path, diff } = buildFocusedRegression("index.html", "timeout-candidate", "value",
    [{ args_json: "[0]", expected_json: "0" }]);
  execFileSync("git", ["apply", "--index", "-"], { cwd: root, input: diff });
  assert.throws(() => verifyRegressionBaseline(path, root), /does_not_demonstrate/);
});
test("mixed assertion failures and timeouts cannot establish baseline evidence", t => {
  const root = mkdtempSync(join(tmpdir(), "fam-mixed-timeout-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "index.html"), "function value(n) {\n  if (n === 1) { while (true) {} }\n  return 1;\n}\n");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  const { path, diff } = buildFocusedRegression("index.html", "mixed-timeout", "value",
    [{args_json:"[0]",expected_json:"0"}, {args_json:"[1]",expected_json:"0"}]);
  execFileSync("git", ["apply", "--index", "-"], { cwd: root, input: diff });
  assert.throws(() => verifyRegressionBaseline(path, root), /does_not_demonstrate/);
});
