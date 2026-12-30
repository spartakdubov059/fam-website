import test from "node:test";
import assert from "node:assert/strict";
import { inspectStagedChanges, isolatedFailureCode, isolatedTestCommand, runIsolatedTests } from "../../scripts/fam-verify-proposed-tests.mjs";
const hash = "a".repeat(40);
const change = (path, status = "A", mode = "100644") =>
  `:000000 ${mode} ${"0".repeat(40)} ${hash} ${status}\0${path}\0`;

test("new regression tests are included with new behavior", () => {
  assert.deepEqual(inspectStagedChanges(change("index.html") + change("tests/ui/example.test.mjs")),
    ["tests/ui/example.test.mjs"]);
  assert.throws(() => inspectStagedChanges(change("js/example.js")), /behavior_requires/);
  assert.deepEqual(inspectStagedChanges(change("index.html"), { timeAgoValidated: true }), []);
  assert.throws(() => inspectStagedChanges(change("js/example.js"), { timeAgoValidated: true }), /behavior_requires/);
  assert.throws(() => inspectStagedChanges(change("index.html") + change("tests/security/example.test.mjs")), /behavior_requires/);
});

test("deletions, symlinks, executable files and malformed diffs fail closed", () => {
  for (const raw of ["", change("tests/example.test.mjs", "D"), change("tests/link.test.mjs", "A", "120000"),
    change("tests/example.test.mjs", "A", "100755"), change("../escape"), "bad\0path\0"]) {
    assert.throws(() => inspectStagedChanges(raw));
  }
  assert.deepEqual(inspectStagedChanges(change("css/style.css")), []);
});

test("proposed tests run without network, host credentials or writable checkout", () => {
  const args = isolatedTestCommand(["tests/ui/example.test.mjs"], "/synthetic/workspace");
  assert.deepEqual(args.slice(0, 4), ["run", "--rm", "--network", "none"]);
  assert.ok(args.includes("--read-only"));
  assert.ok(args.includes("no-new-privileges"));
  assert.ok(args.includes("type=bind,source=/synthetic/workspace,target=/workspace,readonly"));
  assert.ok(!args.includes("--privileged"));
  assert.deepEqual(args.filter((_, i) => args[i - 1] === "--env"),
    ["HOME=/tmp", "FAM_ISOLATED_TEST=1", "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=safe.directory", "GIT_CONFIG_VALUE_0=/workspace"]);
  assert.deepEqual(args.slice(-7), ["timeout", "--signal=TERM", "--kill-after=5s", "120s", "node", "--test", "tests/ui/example.test.mjs"]);
  assert.ok(args.indexOf("node:22") < args.indexOf("timeout"));
  assert.throws(() => isolatedTestCommand(["tests/../private.test.mjs"]));
});
test("the privileged workflow requires isolation for proposed tests", async () => {
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  assert.match(workflow, /node scripts\/fam-verify-proposed-tests\.mjs --isolated/);
});

test("candidate output never reaches the host logs", () => {
  const calls = [];
  const spawn = (...args) => { calls.push(args); return { status: 0 }; };
  assert.equal(runIsolatedTests(["tests/example.test.mjs"], { root: "/synthetic", spawn }), true);
  assert.equal(calls[0][0], "docker");
  assert.equal(calls[0][2].stdio, "ignore");
  assert.equal(runIsolatedTests(["tests/example.test.mjs"], { spawn: () => ({ status: 1 }) }), false);
  assert.equal(runIsolatedTests(["tests/example.test.mjs"], { spawn: () => ({ error: Error("failure") }) }), false);
});

test("isolated failures expose fixed diagnostic codes without candidate output", () => {
  assert.equal(isolatedFailureCode({ error: { code: "ETIMEDOUT", message: "private" } }), "docker_client_timeout");
  assert.equal(isolatedFailureCode({ error: { code: "ENOENT" } }), "docker_unavailable");
  assert.equal(isolatedFailureCode({ status: 125 }), "container_start_failed");
  assert.equal(isolatedFailureCode({ status: 124 }), "container_timeout_or_killed");
  const codes = [];
  assert.equal(runIsolatedTests(["tests/example.test.mjs"], {
    spawn: () => ({ status: 1, stdout: "private", stderr: "private" }),
    reportFailure: code => codes.push(code),
  }), false);
  assert.deepEqual(codes, ["isolated_test_failed"]);
});

test("candidate QA workflows do not execute candidate functions on the host", async () => {
  const { readFileSync } = await import("node:fs");
  const proof = readFileSync(new URL("../../.github/workflows/fam-qwen-isolated-coding-proof.yml", import.meta.url), "utf8");
  const developer = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const integration = readFileSync(new URL("../../.github/workflows/fam-owner-staff-integration.yml", import.meta.url), "utf8");
  const regression = readFileSync(new URL("../../.github/workflows/fam-qwen-coding-regression.yml", import.meta.url), "utf8");
  assert.doesNotMatch(proof, /runInNewContext|candidate\.body/);
  assert.match(proof, /fam-run-isolated-tests\.mjs/);
  assert.match(developer, /fam-run-isolated-tests\.mjs tests\/moderation/);
  assert.match(integration, /fam-run-isolated-tests\.mjs tests\/security/);
  assert.equal((regression.match(/scripts\/fam-run-isolated-tests\.mjs"/g) || []).length, 2);
  for (const file of ["fam-qwen-evidence-replay.sh", "fam-qwen-296-current-replay.sh"]) {
    const replay = readFileSync(new URL("../../tests/integration/" + file, import.meta.url), "utf8");
    assert.match(replay, /fam-run-isolated-tests\.mjs/);
    assert.match(replay, /chmod 755 "\$replay"/);
    assert.doesNotMatch(replay, /node --test tests\/(?:security|integration)/);
  }
});
