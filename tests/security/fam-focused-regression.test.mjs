import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildFocusedRegression, verifyRegressionBaseline } from "../../scripts/fam-focused-regression.mjs";

const source = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { readFileSync } from "node:fs";',
  'test("fixed", () => assert.equal(readFileSync(new URL("../../index.html", import.meta.url), "utf8"), "fixed"));',
].join("\n");

test("generated regression is scoped, bounded and rejects extra imports", () => {
  const built = buildFocusedRegression("index.html", "patch", source);
  assert.match(built.path, /^tests\/agent-generated\/fam-[a-f0-9]{20}\.test\.mjs$/);
  assert.match(built.diff, /new file mode 100644/);
  assert.equal(buildFocusedRegression("../private", "patch", source), null);
  assert.equal(buildFocusedRegression("index.html", "patch", source + '\nimport x from "node:child_process";'), null);
  assert.equal(buildFocusedRegression("index.html", "patch", source + '\nfetch("https://example.invalid");'), null);
  assert.equal(buildFocusedRegression("index.html", "patch", source + "x".repeat(8000)), null);
});

test("baseline must fail by assertion and candidate must pass", t => {
  const root = mkdtempSync(join(tmpdir(), "fam-regression-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  writeFileSync(join(root, "index.html"), "original");
  git("add", "index.html");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  const { path } = buildFocusedRegression("index.html", "patch", source);
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), "// FAM_TARGET: index.html\n" + source);
  assert.doesNotThrow(() => verifyRegressionBaseline(path, root));
  writeFileSync(join(root, "index.html"), "fixed");
  const result = spawnSync(process.execPath, ["--test", join(root, path)], { cwd: root });
  assert.equal(result.status, 0);
  writeFileSync(join(root, path), "// FAM_TARGET: index.html\n" + source.replace('"fixed"));', '"original"));'));
  assert.throws(() => verifyRegressionBaseline(path, root), /does_not_demonstrate/);
});
