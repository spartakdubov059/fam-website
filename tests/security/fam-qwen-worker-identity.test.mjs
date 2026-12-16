import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { qwenWorkerIdentity } from "../../scripts/fam-qwen-worker-identity.mjs";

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
  assert.match(edge, /\["claim", "start", "heartbeat", "advance", "finish"\].*!workerId/);
  assert.equal((edge.match(/p_worker_id: workerId/g) || []).length, 5);
  assert.match(script, /worker_id: workerId/);
  assert.doesNotMatch(edge, /p_worker_id: WORKER_ID/);
});
