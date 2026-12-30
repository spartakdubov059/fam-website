import test from "node:test";
import assert from "node:assert/strict";
import { workerOutcome, processClaimedTasks, processQueueBatch } from "../../supabase/functions/fam-agent-worker/worker-outcome.mjs";

test("queue diagnostics contain only fixed codes and preserve bounded recovery", async () => {
  const codes = [];
  const record = code => codes.push(code);
  let claims = 0;
  const batch = await processQueueBatch(4, async () => {
    claims++;
    return [{ id: String(claims) }];
  }, async task => {
    if (task.id === "1") throw Error("synthetic private exception");
    if (task.id === "2") return "unsaved";
    return "completed";
  }, record);
  assert.deepEqual(codes, ["task_execution_failed", "task_result_unconfirmed"]);
  assert.deepEqual(batch, { claimed:4, completed:2, blocked:0, unsaved:2, queueUnavailable:false });
  for (const [claim, expected] of [
    [async () => { throw Error("synthetic private exception"); }, "claim_failed"],
    [async () => ({ private: "synthetic" }), "claim_invalid"],
    [async () => [{ id:"same" }], "claim_duplicate"],
  ]) {
    codes.length = 0;
    const result = await processQueueBatch(2, claim, async () => "completed", record);
    assert.equal(result.queueUnavailable, true);
    assert.deepEqual(codes, [expected]);
  }
});

const triage = { claimed: 2, plans: 0, dispatched: 1, clarification: 1, unsaved: 0 };
const base = { claimed: 3, completed: 2, blocked: 1, unsaved: 0, ownerTriage: triage };

test("completed and safely blocked work are valid outcomes", () => {
  assert.equal(workerOutcome(base).status, 200);
});

test("partial writes and unavailable triage cannot report success", () => {
  const failed = workerOutcome({ ...base, completed: 1, unsaved: 1 });
  assert.equal(failed.status, 503);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.completed, 1);
  assert.equal(workerOutcome({ ...base, ownerTriage: { ...triage, dispatched: 0, unsaved: 1 } }).status, 503);
  assert.equal(workerOutcome({ ...base, triageUnavailable: true }).body.triage_unavailable, true);
});

test("inconsistent counts fail closed", () => {
  assert.equal(workerOutcome({ ...base, completed: 3 }).status, 502);
  assert.equal(workerOutcome({ ...base, ownerTriage: { ...triage, claimed: 5 } }).status, 502);
  assert.equal(workerOutcome({ ...base, unsaved: -1 }).status, 502);
});

test("one failed or ambiguous task does not strand unrelated leases", async () => {
  const visited = [];
  const counts = await processClaimedTasks(["failed", "ok", "ambiguous", "blocked"], async task => {
    visited.push(task);
    if (task === "failed") throw Error("synthetic transport failure");
    if (task === "ambiguous") return false;
    return task === "ok" ? "completed" : "blocked";
  });
  assert.deepEqual(visited, ["failed", "ok", "ambiguous", "blocked"]);
  assert.deepEqual(counts, { completed: 1, blocked: 1, unsaved: 2 });
  assert.equal(workerOutcome({ claimed: 4, ...counts, ownerTriage: triage }).status, 503);
});

test("leases are acquired one at a time after the preceding task finishes", async () => {
  const events = [];
  let next = 0;
  const batch = await processQueueBatch(3, async () => {
    events.push("claim");
    return [{ id: ++next }];
  }, async task => {
    events.push("finish:" + task.id);
    return task.id === 2 ? "unsaved" : "completed";
  });
  assert.deepEqual(events, ["claim","finish:1","claim","finish:2","claim","finish:3"]);
  assert.deepEqual(batch, { claimed:3, completed:2, blocked:0, unsaved:1, queueUnavailable:false });
});

test("ambiguous claims stop the batch without retrying or hiding partial progress", async () => {
  let calls = 0;
  const batch = await processQueueBatch(5, async () => {
    if (++calls === 2) throw Error("synthetic timeout");
    return [{ id:1 }];
  }, async () => "completed");
  assert.equal(calls, 2);
  assert.deepEqual(batch, { claimed:1, completed:1, blocked:0, unsaved:0, queueUnavailable:true });
  assert.equal(workerOutcome({ ...batch, ownerTriage:triage }).status, 503);
  for (const invalid of [null, [{id:1},{id:2}], [{}]]) {
    const result = await processQueueBatch(1, async () => invalid, async () => { throw Error("unreachable"); });
    assert.equal(result.queueUnavailable, true);
    assert.equal(result.claimed, 0);
  }
  await assert.rejects(() => processQueueBatch(6, async () => [], async () => "completed"));
});

test("a repeated claim is never executed twice even after an unsaved result", async () => {
  const visited = [];
  let claims = 0;
  const batch = await processQueueBatch(5, async () => {
    claims++;
    return [{ id: "synthetic-task" }];
  }, async task => {
    visited.push(task.id);
    return "unsaved";
  });
  assert.equal(claims, 2);
  assert.deepEqual(visited, ["synthetic-task"]);
  assert.deepEqual(batch, { claimed: 1, completed: 0, blocked: 0, unsaved: 1, queueUnavailable: true });
  assert.equal(workerOutcome({ ...batch, ownerTriage: triage }).status, 503);
});

test("a repeated completed claim also stops before a second execution", async () => {
  let processed = 0;
  const batch = await processQueueBatch(3, async () => [{ id: "synthetic-task" }], async () => {
    processed++;
    return "completed";
  });
  assert.equal(processed, 1);
  assert.equal(batch.completed, 1);
  assert.equal(batch.queueUnavailable, true);
});

test("technical completion confirms one ambiguous transport result without retrying rejection", async () => {
  const { finishTechnicalWithConfirmation } = await import("../../supabase/functions/fam-agent-worker/worker-outcome.mjs");
  const body = Object.freeze({ p_task_id:"synthetic", p_healthy:true });
  const calls = [];
  const result = await finishTechnicalWithConfirmation(async (name, payload) => {
    calls.push([name,payload]);
    if (calls.length === 1) throw Error("rpc_transport_unconfirmed");
    return true;
  },body);
  assert.equal(result,true);
  assert.deepEqual(calls,Array(2).fill(["finish_fam_technical_health_task",body]));
  for (const code of ["rpc_failed","rpc_transport_unconfirmed"]) {
    let count=0;
    await assert.rejects(() => finishTechnicalWithConfirmation(async () => { count++; throw Error(code); },body));
    assert.equal(count,code==="rpc_failed"?1:2);
  }
});
