import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

function validTarget(path) {
  return typeof path === "string" && (path === "index.html" ||
    /^js\/[A-Za-z0-9_./-]+\.m?js$/.test(path) && !path.split("/").includes(".."));
}

// The model supplies test text only. The caller owns the target and new path.
export function buildFocusedRegression(target, patch, source) {
  if (!validTarget(target) || typeof source !== "string" || !source.trim() ||
      source.length > 8000 || !source.includes("node:test") ||
      !source.includes("node:assert/strict") || !source.includes("node:fs") ||
      /\0|\r/.test(source)) return null;
  const imports = [...source.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map(m => m[1]);
  if (imports.some(path => !["node:test", "node:assert/strict", "node:fs", "node:vm"].includes(path)) ||
      /\b(?:require|eval|fetch|process|globalThis|child_process)\s*(?:\(|\.|\[)|\bimport\s*\(/.test(source)) return null;
  const id = createHash("sha256").update(target + "\n" + patch).digest("hex").slice(0, 20);
  const path = "tests/agent-generated/fam-" + id + ".test.mjs";
  const body = "// FAM_TARGET: " + target + "\n" + source.trimEnd() + "\n";
  const lines = body.slice(0, -1).split("\n");
  const diff = ["diff --git a/" + path + " b/" + path, "new file mode 100644",
    "--- /dev/null", "+++ b/" + path, "@@ -0,0 +1," + lines.length + " @@",
    ...lines.map(line => "+" + line)].join("\n") + "\n";
  return { path, diff };
}

// Run the new test against an isolated copy of the original target first.
// An assertion failure is required. Startup errors do not establish coverage.
export function verifyRegressionBaseline(testPath, root = process.cwd()) {
  if (!/^tests\/agent-generated\/fam-[a-f0-9]{20}\.test\.mjs$/.test(testPath)) {
    throw new Error("invalid_generated_test_path");
  }
  const body = readFileSync(resolve(root, testPath), "utf8");
  const target = /^\/\/ FAM_TARGET: (.+)$/m.exec(body)?.[1];
  if (!validTarget(target)) throw new Error("invalid_generated_test_target");
  const original = execFileSync("git", ["show", "HEAD:" + target], { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const dir = mkdtempSync(join(tmpdir(), "fam-regression-baseline-"));
  for (const [path, content] of [[target, original], [testPath, body]]) {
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
      /ERR_MODULE_NOT_FOUND|SyntaxError|ERR_TEST_FAILURE.*hookFailed/.test(output)) {
    throw new Error("generated_test_does_not_demonstrate_baseline_failure");
  }
}
