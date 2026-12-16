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

test("confirmed signals are deduplicated and prioritized independently of input order", async () => {
  const { selectInspectorSignals } = await import("../../scripts/fam-agent-governance.mjs");
  const warnings = [
    { code: "repeated_failures", severity: "high", count: 4 },
    { code: "supabase_expired_leases", severity: "high", count: 1 },
    { code: "supabase_expired_leases", severity: "high", count: 2 },
    { code: "arbitrary", severity: "high", count: 20 },
  ];
  const selected = selectInspectorSignals(warnings, "123");
  assert.deepEqual(selected.map(x => x.signal_code), ["worker_expired_lease", "qwen_repeated_failure"]);
  assert.equal(selected[0].occurrences, 2);
  assert.deepEqual(selected, selectInspectorSignals(warnings.toReversed(), "123"));
  assert.deepEqual(selectInspectorSignals(warnings, "missing"), []);
});

test("a confirmed cooldown does not starve another signal; attempts stay bounded", async () => {
  const calls = [];
  await coordinateInspector({ ...config, signal: null,
    signals: Array.from({ length: 7 }, (_, i) => ({ ...signal, event_id: "github:" + i })),
    enqueue: async ({ eventId }) => { calls.push(eventId); return { task_created: false, reason: "signal_cooldown" }; },
    reserve: async () => false, dispatch: async () => assert.fail("unexpected dispatch"),
  });
  assert.equal(calls.length, 5);
});

test("an active task stops further enqueue attempts", async () => {
  let calls = 0;
  await coordinateInspector({ ...config, signals: [signal, signal],
    enqueue: async () => { calls++; return { task_created: false, reason: "coder_task_already_active" }; },
    reserve: async () => false, dispatch: async () => assert.fail("unexpected dispatch"),
  });
  assert.equal(calls, 1);
});
