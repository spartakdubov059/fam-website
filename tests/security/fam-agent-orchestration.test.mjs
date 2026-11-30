import test from "node:test";
import assert from "node:assert/strict";
import { mapInspectorWarning } from "../../scripts/fam-governance-bridge.mjs";
import { runInspectorPipeline } from "../../scripts/fam-agent-orchestration.mjs";

const eventFor = (warning) => ({
  ...mapInspectorWarning(warning),
  event_id: "github:45186664053:" + mapInspectorWarning(warning).signal_code,
});

test("synthetic confirmed Inspector signal reaches queue then Boss-gated Qwen dispatch once", async () => {
  const calls = [];
  const signal = eventFor({ code: "supabase_queue_failures", severity: "high", count: 2 });
  const result = await runInspectorPipeline({
    signal,
    enqueue: async (received) => {
      calls.push(["enqueue", received.signal_code]);
      return { task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" };
    },
    dispatch: async (task) => calls.push(["dispatch", task.task_id, task.signal_code]),
  });
  assert.deepEqual(result, { status: "dispatched" });
  assert.deepEqual(calls, [
    ["enqueue", "worker_queue_failure"],
    ["dispatch", "11111111-1111-4111-8111-111111111111", "worker_queue_failure"],
  ]);
});

test("denied evidence never writes to the queue or starts Qwen", async () => {
  let effects = 0;
  const signal = { ...eventFor({ code: "postmerge_workflow_failure", severity: "high", count: 1 }), source_verified: false };
  const result = await runInspectorPipeline({
    signal,
    enqueue: async () => { effects++; return { task_created: true, task_id: "11111111-1111-4111-8111-111111111111" }; },
    dispatch: async () => { effects++; },
  });
  assert.deepEqual(result, { status: "inspector_denied", reason: "verified_allowlisted_signal_required" });
  assert.equal(effects, 0);
});

test("deduplicated queue response does not dispatch a second Qwen run", async () => {
  let dispatches = 0;
  const result = await runInspectorPipeline({
    signal: eventFor({ code: "repeated_failures", severity: "high", count: 3 }),
    enqueue: async () => ({ task_created: false, reason: "already_active" }),
    dispatch: async () => { dispatches++; },
  });
  assert.deepEqual(result, { status: "queue_not_created", reason: "no_new_task" });
  assert.equal(dispatches, 0);
});

test("malformed queue response cannot trigger Qwen dispatch", async () => {
  let dispatches = 0;
  const result = await runInspectorPipeline({
    signal: eventFor({ code: "stuck_runs", severity: "high", count: 1 }),
    enqueue: async () => ({ task_created: true, task_id: "not-a-uuid", reason: "queued" }),
    dispatch: async () => { dispatches++; },
  });
  assert.deepEqual(result, { status: "dispatch_denied", reason: "verified_allowlisted_queued_task_required" });
  assert.equal(dispatches, 0);
});

test("wrong scope prevents any queue or workflow side effect", async () => {
  let effects = 0;
  const result = await runInspectorPipeline({
    signal: eventFor({ code: "postmerge_workflow_failure", severity: "high", count: 1 }),
    scope: "FAM_RU",
    enqueue: async () => { effects++; return { task_created: true, task_id: "11111111-1111-4111-8111-111111111111" }; },
    dispatch: async () => { effects++; },
  });
  assert.equal(result.status, "inspector_denied");
  assert.equal(effects, 0);
});

test("queue transport failure is reported without retry or dispatch", async () => {
  let enqueues = 0;
  let dispatches = 0;
  const result = await runInspectorPipeline({
    signal: eventFor({ code: "supabase_queue_failures", severity: "high", count: 2 }),
    enqueue: async () => { enqueues++; throw new Error("private transport detail"); },
    dispatch: async () => { dispatches++; },
  });
  assert.deepEqual(result, { status: "queue_unconfirmed", reason: "enqueue_failed_or_unconfirmed" });
  assert.equal(enqueues, 1);
  assert.equal(dispatches, 0);
  assert.equal(JSON.stringify(result).includes("private transport detail"), false);
});

test("workflow dispatch failure is reported without redispatch", async () => {
  let enqueues = 0;
  let dispatches = 0;
  const result = await runInspectorPipeline({
    signal: eventFor({ code: "repeated_failures", severity: "high", count: 3 }),
    enqueue: async () => {
      enqueues++;
      return { task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" };
    },
    dispatch: async () => { dispatches++; throw new Error("private dispatch detail"); },
  });
  assert.deepEqual(result, { status: "dispatch_unconfirmed", reason: "workflow_dispatch_failed_or_unconfirmed" });
  assert.equal(enqueues, 1);
  assert.equal(dispatches, 1);
  assert.equal(JSON.stringify(result).includes("private dispatch detail"), false);
});
