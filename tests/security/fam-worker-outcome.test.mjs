import test from "node:test";
import assert from "node:assert/strict";
import { workerOutcome, processClaimedTasks } from "../../supabase/functions/fam-agent-worker/worker-outcome.mjs";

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
