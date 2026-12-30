import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMergeTree, rehearseIntegrationPairs } from "../../scripts/fam-integration-rehearsal.mjs";
import { buildIntegrationPlan, formatIntegrationPlan } from "../../scripts/fam-integration-coordinator.mjs";

const tree = "a".repeat(40), left = "b".repeat(40), right = "c".repeat(40);
test("merge-tree distinguishes conflicts, clean trees and unavailable evidence", () => {
  assert.deepEqual(parseMergeTree(0, tree + "\0"), { state: "clean", files: [] });
  assert.deepEqual(parseMergeTree(1, tree + "\0index.html\0netlify.toml\0\0details"),
    { state: "conflict", files: ["index.html","netlify.toml"] });
  for (const [status, output] of [[128,""],[1,tree + "\0../secret\0\0"],[1,"bad"],[1,tree + "\0"]]) {
    assert.equal(parseMergeTree(status, output).state, "unavailable");
  }
});

test("rehearsal fetches only validated SHAs and never checks out or executes candidate code", () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command,args,options });
    if (args[0] === "cat-file") return { status: 1 };
    if (args[0] === "fetch") return { status: 0 };
    if (args[0] === "merge-tree") return { status: 1, stdout: tree + "\0index.html\0\0" };
    throw Error("unexpected command");
  };
  const result = rehearseIntegrationPairs({ repository: "example/project", token: "synthetic-test-token", run,
    pulls: [{ number: 1, head: { sha: left } }, { number: 2, head: { sha: right } },
      { number: 3, head: { sha: "--unsafe" } }], disputes: [{ prs: [1,2], highRisk: true }, { prs: [1,3] }] });
  assert.deepEqual(result, [{ prs: [1,2], heads: [left,right], state: "conflict", files: ["index.html"] }]);
  assert.ok(calls.every(c => c.command === "git" && ["cat-file","fetch","merge-tree"].includes(c.args[0])));
  assert.ok(calls.filter(c => c.args[0] !== "fetch").every(c => !c.options.env.GIT_CONFIG_VALUE_0));
  assert.doesNotMatch(JSON.stringify(calls.map(c => c.args)), /synthetic-test-token/);
  const plan = buildIntegrationPlan({ pulls: [{ number: 1, head: {sha:left} }, { number: 2, head: {sha:right} }],
    disputes: [{ prs: [1,2], files: ["index.html"] }], rehearsals: result });
  assert.match(formatIntegrationPlan(plan), /конфликт текста/);
});

test("real Git can rehearse existing commits without network or a worktree merge", () => {
  // merge-tree writes Git objects. Keep those writes outside the read-only checkout.
  const cwd = mkdtempSync(join(tmpdir(), "fam-rehearsal-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "commit", "-q", "--allow-empty", "-m", "synthetic"], { cwd });
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    const result = rehearseIntegrationPairs({ repository: "example/project", token: "synthetic-local-only",
      run: (command, args, options) => spawnSync(command, args, { ...options, cwd }),
      pulls: [{ number: 1, head: { sha: head } }, { number: 2, head: { sha: head } }], disputes: [{ prs: [1,2] }] });
    assert.deepEqual(result, [{ prs: [1,2], heads: [head,head], state: "clean", files: [] }]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test("changed or missing heads never reuse a clean rehearsal", () => {
  const disputes = [{ prs: [1,2], files: ["index.html"] }];
  const rehearsals = [{ prs: [1,2], heads: [left,right], state: "clean", files: [] }];
  for (const head of [undefined, { sha: tree }]) {
    const plan = buildIntegrationPlan({ disputes, rehearsals,
      pulls: [{ number: 1, head: {sha:left} }, { number: 2, head }] });
    assert.equal(plan.groups[0].rehearsals[0].state, "stale");
    assert.doesNotMatch(formatIntegrationPlan(plan), /текстовое объединение возможно/);
  }
  const plan = buildIntegrationPlan({ disputes, rehearsals,
    pulls: [{ number: 1, head: {sha:left} }, { number: 2, head: {sha:right} }] });
  assert.match(formatIntegrationPlan(plan), /текстовое объединение возможно/);
  assert.match(formatIntegrationPlan(plan), /bbbbbbbbbbbb \/ cccccccccccc/);
});

test("real divergent Git heads bind conflict evidence to the tested revisions", () => {
  const cwd = mkdtempSync(join(tmpdir(), "fam-head-binding-"));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore","pipe","pipe"] }).trim();
  const commit = message => {
    git("add", "example.txt");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  try {
    git("init", "-q");
    writeFileSync(join(cwd, "example.txt"), "base\n");
    const base = commit("base");
    writeFileSync(join(cwd, "example.txt"), "left\n");
    const a = commit("left");
    git("checkout", "-q", "--detach", base);
    writeFileSync(join(cwd, "example.txt"), "right\n");
    const b = commit("right");
    const pulls = [{ number: 1, head: { sha: a } }, { number: 2, head: { sha: b } }];
    const disputes = [{ prs: [1,2], files: ["example.txt"] }];
    const rehearsals = rehearseIntegrationPairs({ repository: "example/project", token: "synthetic-local-only",
      pulls, disputes, run: (command, args, options) => spawnSync(command, args, { ...options, cwd }) });
    assert.equal(rehearsals[0].state, "conflict");
    assert.deepEqual(rehearsals[0].heads, [a,b]);
    assert.match(formatIntegrationPlan(buildIntegrationPlan({ pulls, disputes, rehearsals })), /конфликт текста/);
    const changed = [{ number: 1, head: { sha: base } }, pulls[1]];
    assert.doesNotMatch(formatIntegrationPlan(buildIntegrationPlan({ pulls: changed, disputes, rehearsals })), /конфликт текста/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
