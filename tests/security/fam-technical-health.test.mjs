import test from "node:test";
import { validateTechnicalHealth } from "../../supabase/functions/_shared/fam-technical-health.mjs";
import assert from "node:assert/strict";
import { inspectTechnicalHealth, fetchTechnicalHealth } from "../../scripts/fam-technical-health.mjs";
import { mapInspectorWarning, INSPECTOR_SIGNAL_CODES } from "../../scripts/fam-governance-bridge.mjs";
import { validateClaimResponse } from "../../scripts/fam-agent-bridge.mjs";

test("only repeated confirmed technical observations trigger INSPECTOR", async () => {
  const body = (state, consecutive_issues, reasons = ["issue","repeated_issue"].includes(state) ? ["schedule"] : []) =>
    ({ ok: true, health: { state, consecutive_issues, reasons } });
  assert.equal(inspectTechnicalHealth(body("healthy", 0)), null);
  for (const [state, count] of [["unobserved", 0], ["stale", 2], ["issue", 1]]) {
    assert.equal(inspectTechnicalHealth(body(state, count)).severity, "medium");
  }
  const warning = inspectTechnicalHealth(body("repeated_issue", 2));
  assert.deepEqual(mapInspectorWarning(warning), { signal_code: "technical_health_failure", occurrences: 2 });
  assert.match(warning.message, /настройки расписаний/);
  assert.throws(() => inspectTechnicalHealth(body("issue", 1, ["unknown"])));
  assert.throws(() => inspectTechnicalHealth(body("issue", 1, ["schedule", "schedule"])));
  assert.ok(INSPECTOR_SIGNAL_CODES.includes("technical_health_failure"));
  for (const bad of [body("healthy", 1), body("issue", 0), body("repeated_issue", 1), { ok: false }])
    assert.throws(() => inspectTechnicalHealth(bad));
  await assert.rejects(() => fetchTechnicalHealth({ url: "https://example.invalid", token: "test-token-only",
    fetchImpl: async () => ({ ok: false }) }));
});

test("technical signal crosses the fixed coder claim contract without free text", () => {
  const task = { id: "00000000-0000-4000-8000-000000000001", task_key: "audit_agent_infrastructure",
    event_code: "technical_health_failure", page_area: "agent_infrastructure", occurrences: 2 };
  assert.equal(validateClaimResponse({ ok: true, task }).task_key, "audit_agent_infrastructure");
  assert.throws(() => validateClaimResponse({ ok: true, task: { ...task, task_instruction: "extra" } }));
});

test("bridge preserves only validated technical causes end to end", () => {
  const health = { state: "repeated_issue", consecutive_issues: 2, reasons: ["cron_execution"] };
  const bridged = validateTechnicalHealth(health);
  assert.deepEqual(bridged, health);
  assert.match(inspectTechnicalHealth({ ok: true, health: bridged }).message, /фактические запуски/);
  assert.throws(() => validateTechnicalHealth({ ...health, private_data: "unexpected" }));
  assert.throws(() => validateTechnicalHealth({ ...health, reasons: ["untrusted"] }));
});
test("daily technical report distinguishes healthy, stale, unavailable and untrusted evidence", async () => {
  const { fetchTechnicalObservation, renderTechnicalObservation } = await import("../../scripts/fam-technical-health.mjs");
  const healthy = { state: "healthy", consecutive_issues: 0, reasons: [] };
  const observation = await fetchTechnicalObservation({ url: "https://example.invalid", token: "test-token-only",
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, health: healthy }) }) });
  assert.deepEqual(observation, healthy);
  assert.match(renderTechnicalObservation(observation), /последняя проверка успешна/);
  assert.match(renderTechnicalObservation({ state: "stale", consecutive_issues: 2, reasons: ["schedule"] }), /устарело/);
  assert.match(renderTechnicalObservation(), /не подтверждено/);
  assert.match(renderTechnicalObservation({ ...healthy, private: "secret" }), /отклонено/);
  await assert.rejects(() => fetchTechnicalObservation({ url: "https://example.invalid", token: "test-token-only",
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, health: { ...healthy, reasons: ["unknown"] } }) }) }));
});
test("an unobserved state cannot carry fabricated failures", () => {
  for (const health of [
    {state:"unobserved",consecutive_issues:1,reasons:[]},
    {state:"unobserved",consecutive_issues:0,reasons:["schedule"]},
  ]) assert.throws(() => validateTechnicalHealth(health));
  assert.deepEqual(validateTechnicalHealth({state:"unobserved",consecutive_issues:0,reasons:[]}),
    {state:"unobserved",consecutive_issues:0,reasons:[]});
});
