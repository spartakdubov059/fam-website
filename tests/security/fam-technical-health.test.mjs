import test from "node:test";
import assert from "node:assert/strict";
import { inspectTechnicalHealth, fetchTechnicalHealth } from "../../scripts/fam-technical-health.mjs";
import { mapInspectorWarning, INSPECTOR_SIGNAL_CODES } from "../../scripts/fam-governance-bridge.mjs";
import { validateClaimResponse } from "../../scripts/fam-agent-bridge.mjs";

test("only repeated confirmed technical observations trigger INSPECTOR", async () => {
  const body = (state, consecutive_issues) => ({ ok: true, health: { state, consecutive_issues } });
  assert.equal(inspectTechnicalHealth(body("healthy", 0)), null);
  for (const [state, count] of [["unobserved", 0], ["stale", 2], ["issue", 1]]) {
    assert.equal(inspectTechnicalHealth(body(state, count)).severity, "medium");
  }
  const warning = inspectTechnicalHealth(body("repeated_issue", 2));
  assert.deepEqual(mapInspectorWarning(warning), { signal_code: "technical_health_failure", occurrences: 2 });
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
