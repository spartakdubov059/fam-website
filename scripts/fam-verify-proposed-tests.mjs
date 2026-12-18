import { verifyRegressionBaseline, reviewedContractForGenerated } from "./fam-focused-regression.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Read the staged diff after git apply --index. This includes newly created
// files, which an ordinary git diff would omit.
export function inspectStagedChanges(raw, { timeAgoValidated = false } = {}) {
  const parts = raw.split("\0");
  if (parts.pop() !== "" || parts.length % 2 !== 0 || !parts.length) {
    throw new Error("invalid_staged_diff");
  }
  const tests = [];
  let behavior = false;
  const paths = [];
  for (let i = 0; i < parts.length; i += 2) {
    const header = /^:(000000|100644) (100644) [0-9a-f]+ [0-9a-f]+ ([AM])$/.exec(parts[i]);
    const path = parts[i + 1];
    if (!header || !path || path.startsWith("/") || path.split("/").includes("..")) {
      throw new Error("unsupported_staged_change");
    }
    paths.push(path);
    if (path === "index.html" || path.startsWith("js/") || path === "scripts/fam-agent-governance.mjs") behavior = true;
    if (/^tests\/[A-Za-z0-9_./-]+\.test\.mjs$/.test(path) &&
        !/^tests\/(?:security|moderation|agent-benchmark)\//.test(path)) tests.push(path);
  }
  // The workflow separately validates the narrowly scoped timeAgo edit
  // against its committed benchmark before setting this flag.
  const validatedException = timeAgoValidated && paths.length === 1 && paths[0] === "index.html";
  if (behavior && !tests.length && !validatedException) throw new Error("behavior_requires_executable_regression");
  return [...new Set(tests)];
}

// Model-proposed tests execute in a disposable container. The checkout is
// read-only, no host environment is forwarded, and networking is disabled.
export function isolatedTestCommand(tests, root = process.cwd()) {
  if (!Array.isArray(tests) || !tests.length || tests.some(path =>
    !/^tests\/[A-Za-z0-9_./-]+\.test\.mjs$/.test(path) ||
    path.split("/").some(part => !part || part === "." || part === ".."))) {
    throw new Error("invalid_isolated_test_paths");
  }
  return ["run", "--rm", "--network", "none", "--read-only", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges", "--pids-limit", "64", "--memory", "512m",
    "--cpus", "1", "--user", "65534:65534", "--tmpfs", "/tmp:rw,noexec,nosuid,size=256m",
    "--env", "HOME=/tmp", "--env", "GIT_CONFIG_COUNT=1", "--env", "GIT_CONFIG_KEY_0=safe.directory",
    "--env", "GIT_CONFIG_VALUE_0=/workspace",
    "--mount", "type=bind,source=" + resolve(root) + ",target=/workspace,readonly",
    "--workdir", "/workspace", "node:22",
    // Bound the container's own lifetime even if the Docker client disconnects.
    "timeout", "--signal=TERM", "--kill-after=5s", "120s", "node", "--test", ...tests];
}

// Candidate code can print arbitrary data or workflow commands. Never forward
// its output to Actions logs, even though the container has no network.
export function isolatedFailureCode(result) {
  if (result.error?.code === "ETIMEDOUT") return "docker_client_timeout";
  if (result.error?.code === "ENOENT") return "docker_unavailable";
  if (result.error || result.signal) return "docker_client_error";
  if (result.status === 124 || result.status === 137) return "container_timeout_or_killed";
  if (result.status === 125 || result.status === 126 || result.status === 127) return "container_start_failed";
  return result.status === 0 ? null : "isolated_test_failed";
}

export function runIsolatedTests(tests, { root = process.cwd(), spawn = spawnSync,
  reportFailure = code => console.error(code) } = {}) {
  const result = spawn("docker", isolatedTestCommand(tests, root), {
    stdio: "ignore", timeout: 180_000,
  });
  const failure = isolatedFailureCode(result);
  if (failure) reportFailure(failure);
  return failure === null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const raw = execFileSync("git", ["diff", "--cached", "--raw", "--no-renames", "-z", "--no-abbrev"], { encoding: "utf8" });
    const tests = inspectStagedChanges(raw, { timeAgoValidated: process.env.FAM_TIME_AGO_VALIDATED === "true" });
    if (tests.length) {
      const contracts = [];
      for (const path of tests.filter(path => path.startsWith("tests/agent-generated/"))) {
        verifyRegressionBaseline(path);
        contracts.push(...reviewedContractForGenerated(readFileSync(path, "utf8")));
      }
      const isolated = process.argv.includes("--isolated");
      // The local replay path is limited to already validated canonical
      // templates. Arbitrary proposed tests must always use the container.
      if (!isolated && tests.some(path => !path.startsWith("tests/agent-generated/"))) {
        throw new Error("untrusted_tests_require_isolation");
      }
      if (isolated) {
        if (!runIsolatedTests([...new Set([...tests, ...contracts])])) throw new Error("proposed_regression_failed");
      } else {
        const result = spawnSync(process.execPath, ["--test", ...tests], { stdio: "inherit" });
        if (result.error || result.status !== 0) throw new Error("proposed_regression_failed");
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
