import test from "node:test";
import assert from "node:assert/strict";
import { validateWorkerExecutionHealth, fetchWorkerExecutionHealth, inspectWorkerExecutionHealth } from "../../scripts/fam-worker-execution-health.mjs";
import { mapInspectorWarning } from "../../scripts/fam-governance-bridge.mjs";

test("only fixed aggregate health fields cross the bridge", async () => {
  const health = { state: "healthy", consecutive_failures: 0, recent_failure: false };
  const result = await fetchWorkerExecutionHealth({ url: "https://bridge.example", token: "synthetic-token",
    fetchImpl: async (_, options) => {
      assert.deepEqual(JSON.parse(options.body), { action: "worker_execution_health" });
      return Response.json({ ok: true, health });
    } });
  assert.deepEqual(result, health);
  assert.equal(inspectWorkerExecutionHealth(result), null);
  for (const bad of [{ ...health, state: "invented" }, { ...health, consecutive_failures: -1 },
    { ...health, recent_failure: "false" }, { ...health, payload: "private" }]) {
    assert.throws(() => validateWorkerExecutionHealth({ ok: true, health: bad }));
  }
});

test("stale and repeated partial outcomes reach Inspector without treating missing data as healthy", () => {
  const stale = inspectWorkerExecutionHealth({ state: "stale", consecutive_failures: 0 });
  assert.equal(mapInspectorWarning(stale).signal_code, "worker_queue_failure");
  assert.equal(inspectWorkerExecutionHealth({ state: "partial", consecutive_failures: 2 }).severity, "high");
  assert.equal(inspectWorkerExecutionHealth({ state: "healthy", consecutive_failures: 0, recent_failure: true }).severity, "medium");
  assert.equal(inspectWorkerExecutionHealth(null).severity, "medium");
});
