import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { qwenWorkerIdentity, qwenStageIdentity } from "../../scripts/fam-qwen-worker-identity.mjs";

test("lease identity changes for every run attempt and rejects malformed inputs", () => {
  const identity = (run, attempt) => qwenWorkerIdentity({ GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt });
  assert.equal(identity("1001", "1"), "fam-agent-qwen-coder-v1-1001-1");
  assert.notEqual(identity("1001", "1"), identity("1001", "2"));
  assert.notEqual(identity("1001", "1"), identity("1002", "1"));
  for (const [run, attempt] of [[undefined, "1"], ["1", "0"], ["1", "01"], ["x", "1"], ["1\n", "1"], ["1".repeat(21), "1"]]) {
    assert.throws(() => identity(run, attempt));
  }
});

test("bridge requires a run-scoped identity for every lifecycle action", () => {
  const edge = readFileSync(new URL("../../supabase/functions/fam-agent-coder-bridge/index.ts", import.meta.url), "utf8");
  const script = readFileSync(new URL("../../scripts/fam-agent-bridge.mjs", import.meta.url), "utf8");
  assert.match(edge, /\["claim", "start", "heartbeat", "advance", "finish", "retry_qa"\].*!workerId/);
  assert.equal((edge.match(/p_worker_id: workerId/g) || []).length, 7);
  assert.match(script, /worker_id: workerId/);
  assert.doesNotMatch(edge, /p_worker_id: WORKER_ID/);
});

test("QA results are recorded only on a fresh trusted runner after verification", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const verify = workflow.split("  verify:\n")[1]?.split("  record_qa:\n")[0];
  const record = workflow.split("  record_qa:\n")[1]?.split("  prepare_review:\n")[0];
  assert.ok(verify && record);
  assert.match(verify, /name: Проверить синтаксис встроенного JavaScript/);
  assert.doesNotMatch(verify, /secrets\.|FAM_AGENT_WORKER_TOKEN|FAM_AGENT_BRIDGE_URL/);
  assert.match(record, /needs: \[generate, verify\]/);
  assert.match(record, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(record, /qa_passed.*qa_failed/);
  assert.match(record, /FAM_AGENT_WORKER_TOKEN: \$\{\{ secrets\.FAM_AGENT_QA_TOKEN \}\}/);
  assert.equal((workflow.match(/secrets\.FAM_AGENT_QA_TOKEN/g) || []).length, 3);
  const retry = record.split("name: Запланировать одну попытку после подтверждённого провала QA")[1];
  assert.ok(retry);
  assert.match(retry, /FAM_AGENT_WORKER_TOKEN: \$\{\{ secrets\.FAM_AGENT_QA_TOKEN \}\}/);
  assert.doesNotMatch(verify, /FAM_AGENT_QA_TOKEN/);
  assert.doesNotMatch(record, /download-artifact|git apply|node --test/);
});

test("PR preparation never receives bridge credentials or records its own result", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const preparation = workflow.split("  prepare_review:\n")[1]?.split("  record_pr:\n")[0];
  const record = workflow.split("  record_pr:\n")[1];
  assert.ok(preparation && record);
  assert.doesNotMatch(preparation, /FAM_AGENT_WORKER_TOKEN|FAM_AGENT_BRIDGE_URL|FAM_RESULT_STAGE=/);
  assert.match(record, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(record, /FAM_RESULT_STAGE="pr_created"/);
  assert.match(record, /FAM_AGENT_WORKER_TOKEN: \$\{\{ secrets\.FAM_AGENT_QA_TOKEN \}\}/);
  assert.match(record, /headRefOid/);
  assert.doesNotMatch(record, /download-artifact|git apply|node --test/);
});

test("a failed branch check cannot prevent recording an already-created PR", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const preparation = workflow.split("  prepare_review:\n")[1]?.split("  record_pr:\n")[0];
  const record = workflow.split("  record_pr:\n")[1]?.split("  review_checks:\n")[0];
  const checks = workflow.split("  review_checks:\n")[1];
  assert.ok(preparation && record && checks);
  assert.match(preparation, /gh pr create --draft/);
  assert.doesNotMatch(preparation, /gh run watch|gh workflow run/);
  assert.match(record, /needs: \[generate, verify, prepare_review\]/);
  assert.doesNotMatch(record, /review_checks/);
  assert.match(checks, /needs: prepare_review/);
  assert.match(checks, /gh run watch "\$TEST_RUN_ID" --exit-status/);
  assert.match(checks, /if: failure\(\)/);
  assert.doesNotMatch(checks, /FAM_AGENT_WORKER_TOKEN|FAM_AGENT_BRIDGE_URL/);
});

test("dispatched regression tests do not persist checkout credentials", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/moderation-regression.yml", import.meta.url), "utf8");
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /uses: actions\/checkout@[^\n]+\n\s+with:\n\s+persist-credentials: false/);
  assert.doesNotMatch(workflow, /secrets\./);
});

test("rerun of a downstream stage retains the original claim fence only", () => {
  const env = { GITHUB_RUN_ID: "1001", GITHUB_RUN_ATTEMPT: "3", FAM_CODER_LEASE_ATTEMPT: "1" };
  assert.equal(qwenStageIdentity(env), "fam-agent-qwen-coder-v1-1001-1");
  for (const attempt of ["0", "4", "01", "x", ""]) {
    assert.throws(() => qwenStageIdentity({ ...env, FAM_CODER_LEASE_ATTEMPT: attempt }));
  }
});

test("QA evidence includes every file changed by the trusted CSP refresh", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const verify = workflow.split("  verify:\n")[1]?.split("  record_qa:\n")[0];
  const preparation = workflow.split("  prepare_review:\n")[1]?.split("  record_pr:\n")[0];
  assert.ok(verify && preparation);
  const csp = verify.indexOf("node scripts/fam-refresh-inline-csp.mjs");
  const stage = verify.indexOf("git add -u -- index.html netlify.toml");
  const evidence = verify.indexOf("node scripts/fam-legal-patch-review.mjs");
  assert.ok(csp >= 0 && csp < stage && stage < evidence);
  assert.match(preparation, /git add -A[\s\S]*git write-tree/);
  assert.match(preparation, /ACTUAL_TREE.*QA_CANDIDATE_TREE/);
});
