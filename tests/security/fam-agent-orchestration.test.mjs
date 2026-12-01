import test from "node:test";
import assert from "node:assert/strict";
import { mapInspectorWarning } from "../../scripts/fam-governance-bridge.mjs";
import { checkIntegrationAdmission, runInspectorPipeline } from "../../scripts/fam-agent-orchestration.mjs";

const eventFor = (warning) => ({
  ...mapInspectorWarning(warning),
  event_id: "github:45186664053:" + mapInspectorWarning(warning).signal_code,
});

test("synthetic confirmed Inspector signal reaches queue then Boss-gated Qwen dispatch once", async () => {
  const calls = [];
  const signal = eventFor({ code: "supabase_queue_failures", severity: "high", count: 2 });
  const result = await runInspectorPipeline({
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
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
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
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
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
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
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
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
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
    signal: eventFor({ code: "postmerge_workflow_failure", severity: "high", count: 1 }),
    scope: "FAM_RU",
    enqueue: async () => { effects++; return { task_created: true, task_id: "11111111-1111-4111-8111-111111111111" }; },
    dispatch: async () => { effects++; },
  });
  assert.equal(result.status, "inspector_denied");
  assert.equal(effects, 0);
});

test("uncertain enqueue and dispatch return bounded states without repeating either action", async () => {
  const signal = eventFor({ code: "supabase_queue_failures", severity: "high", count: 2 });
  let enqueues = 0;
  let dispatches = 0;
  const enqueueUnknown = await runInspectorPipeline({
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
    signal,
    enqueue: async () => { enqueues++; throw new Error("transport"); },
    dispatch: async () => { dispatches++; },
  });
  assert.equal(enqueueUnknown.status, "queue_response_unverified");
  assert.equal(enqueues, 1);
  assert.equal(dispatches, 0);
  const dispatchUnknown = await runInspectorPipeline({
    readQueueHealth: async () => ({ queued: 0, claimed: 0, in_progress: 0 }),
    signal,
    enqueue: async () => ({ task_created: true, task_id: "11111111-1111-4111-8111-111111111111" }),
    dispatch: async () => { dispatches++; throw new Error("transport"); },
  });
  assert.equal(dispatchUnknown.status, "dispatch_unconfirmed");
  assert.equal(enqueues, 1);
  assert.equal(dispatches, 1);
});

test("capacity preflight is conservative and rejects incomplete counts", () => {
  assert.equal(checkIntegrationAdmission({ queued: 1, claimed: 1, in_progress: 0 }).allowed, true);
  assert.equal(checkIntegrationAdmission({ queued: 1, claimed: 1, in_progress: 1 }).reason, "integration_capacity_reached");
  for (const bad of [null, {}, { queued: -1, claimed: 0, in_progress: 0 },
    { queued: "0", claimed: 0, in_progress: 0 }]) {
    assert.equal(checkIntegrationAdmission(bad).reason, "queue_capacity_unverified");
  }
});

test("capacity exhaustion and unavailable health never enqueue or dispatch", async () => {
  const signal = eventFor({ code: "supabase_queue_failures", severity: "high", count: 2 });
  let effects = 0;
  for (const readQueueHealth of [
    async () => ({ queued: 3, claimed: 0, in_progress: 0 }),
    async () => { throw new Error("unavailable"); },
    undefined,
  ]) {
    const result = await runInspectorPipeline({ signal, readQueueHealth,
      enqueue: async () => { effects++; },
      dispatch: async () => { effects++; },
    });
    assert.equal(result.status, "admission_deferred");
  }
  assert.equal(effects, 0);
});
