import test from "node:test";
import assert from "node:assert/strict";
import { collectReleaseChecks, selectReleaseChecks } from "../../scripts/fam-github-release-evidence.mjs";

const sha = "a".repeat(40);
const repository = "owner/repo";
const run = (extra = {}) => ({
  id: 1, name: "FAM agent governance", path: ".github/workflows/fam-agent-governance.yml",
  head_sha: sha, repository: { full_name: repository }, head_repository: { full_name: repository },
  event: "pull_request", run_number: 1, run_attempt: 1, status: "completed", conclusion: "success",
  ...extra,
});
const governance = runs => selectReleaseChecks(runs, sha, repository).find(x => x.name === "FAM agent governance");

test("only exact repository, workflow path, event and revision count", () => {
  for (const extra of [
    { head_sha: "b".repeat(40) }, { path: ".github/workflows/other.yml" },
    { repository: { full_name: "other/repo" } }, { head_repository: { full_name: "fork/repo" } },
    { event: "workflow_dispatch" }, { id: 0 },
  ]) assert.equal(governance([run(extra)]).status, "unverified");
  assert.equal(governance([run()]).conclusion, "success");
});

test("latest attempt wins and ambiguous evidence fails closed", () => {
  assert.equal(governance([run(), run({ id: 2, run_attempt: 2, status: "in_progress", conclusion: null })]).status, "in_progress");
  assert.equal(governance([run(), run({ id: 2, run_number: 2, conclusion: "failure" })]).conclusion, "failure");
  assert.equal(governance([run(), run({ id: 2 })]).status, "unverified");
});

test("pagination is bounded and incomplete responses cannot prove success", async () => {
  const calls = [];
  const checks = await collectReleaseChecks({ sha, repository, token: "synthetic", fetchImpl: async (url, options) => {
    calls.push(url);
    assert.equal(options.headers.Authorization, "Bearer synthetic");
    const page = calls.length;
    return { ok: true, json: async () => ({ total_count: 101, workflow_runs:
      page === 1 ? Array.from({ length: 100 }, (_, i) => run({ id: i + 1, run_number: i + 1 })) : [run({ id: 101, run_number: 101 })] }) };
  } });
  assert.equal(calls.length, 2);
  assert.equal(checks.find(x => x.name === "FAM agent governance").run_id, "101");
  for (const data of [{ total_count: 301, workflow_runs: [] }, { total_count: 1, workflow_runs: [] }, { total_count: 2, workflow_runs: [run(), run()] }]) {
    await assert.rejects(collectReleaseChecks({ sha, repository, token: "synthetic",
      fetchImpl: async () => ({ ok: true, json: async () => data }) }), /incomplete_run_list/);
  }
  await assert.rejects(collectReleaseChecks({ sha: "main", repository, token: "synthetic" }), /invalid_release_target/);
  await assert.rejects(collectReleaseChecks({ sha, repository, token: "" }), /github_token_missing/);
});
