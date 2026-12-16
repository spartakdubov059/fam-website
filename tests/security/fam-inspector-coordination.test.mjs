import test from "node:test";
import assert from "node:assert/strict";
import { coordinateInspector } from "../../scripts/fam-agent-governance.mjs";

const signal = { signal_code: "ci_workflow_failure", event_id: "github:123:ci_workflow_failure", occurrences: 1 };
const config = { bridgeUrl: "https://example.invalid", bridgeToken: "synthetic-token", signal };

test("confirmed enqueue reserves before dispatch, once", async () => {
  const calls = [];
  const result = await coordinateInspector({ ...config,
    enqueue: async () => { calls.push("enqueue"); return { task_created: true, reason: "queued" }; },
    reserve: async () => { calls.push("reserve"); return true; },
    dispatch: async () => { calls.push("dispatch"); },
  });
  assert.deepEqual(calls, ["enqueue", "reserve", "dispatch"]);
  assert.match(result, /задание создано/);
});

test("uncertain enqueue never dispatches or leaks errors", async () => {
  let effects = 0;
  const result = await coordinateInspector({ ...config,
    enqueue: async () => { throw Error("private diagnostic"); },
    reserve: async () => { effects++; }, dispatch: async () => { effects++; },
  });
  assert.equal(effects, 0);
  assert.doesNotMatch(result, /private diagnostic/);
  assert.match(result, /не подтверждён/);
});

test("uncertain dispatch is not retried; scheduled recovery requires a reservation", async () => {
  let calls = 0;
  const result = await coordinateInspector({ ...config, signal: null, scheduled: true,
    reserve: async () => true, dispatch: async () => { calls++; throw Error("private diagnostic"); },
  });
  assert.equal(calls, 1);
  assert.doesNotMatch(result, /private diagnostic/);
  assert.match(result, /повтор запрещён/);
  await coordinateInspector({ ...config, signal: null, scheduled: true,
    reserve: async () => false, dispatch: async () => { calls++; },
  });
  assert.equal(calls, 1);
});
