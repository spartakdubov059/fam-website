import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { authorizeBossQwenDispatch, authorizeInspectorEnqueue, authorizeStaffAction, STAFF_AUTHORITY_CONTRACT } from "../../scripts/fam-agent-authority.mjs";
import { mapInspectorWarning } from "../../scripts/fam-governance-bridge.mjs";

const base = {
  role: "arbiter",
  action: "propose_reassign",
  scope: "FAM_CURRENT",
  now: Date.parse("2026-11-27T07:00:00Z"),
  evidence: {
    confirmed: true,
    source_verified: true,
    source: "github_actions",
    kind: "workflow_failure",
    run_id: 45186664053,
    task_key: "audit_accessibility",
    lease_expires_at: "2026-11-27T06:30:00Z",
    attempt_count: 0,
    max_attempts: 2,
    duplicate_active: false,
  },
};

test("authority contract names all nine roles and labels policy as non-executing", () => {
  assert.equal(Object.keys(STAFF_AUTHORITY_CONTRACT).length, 9);
  assert.ok(Object.values(STAFF_AUTHORITY_CONTRACT).every((row) =>
    row.denied_actions.includes("merge_pr") && row.denied_actions.includes("read_student_data")));
  assert.match(STAFF_AUTHORITY_CONTRACT.inspector.enforcement_status, /runtime_gate_for_allowlisted_enqueue/);
  assert.match(STAFF_AUTHORITY_CONTRACT.arbiter.enforcement_status, /runtime_gate_for_queued_qwen_dispatch/);
  assert.match(STAFF_AUTHORITY_CONTRACT.legal.enforcement_status, /advisory_capability_contract/);
});

test("Boss retry eligibility requires a confirmed, allowlisted, expired and deduplicated task", () => {
  assert.deepEqual(authorizeStaffAction(base), {
    allowed: true, reason: "verified_bounded_retry_candidate", effect: "eligibility_only_no_queue_write",
  });
  for (const change of [
    { evidence: { ...base.evidence, confirmed: false } },
    { evidence: { ...base.evidence, source_verified: false } },
    { evidence: { ...base.evidence, task_key: "arbitrary_sql" } },
    { evidence: { ...base.evidence, lease_expires_at: "2026-11-27T07:05:00Z" } },
    { evidence: { ...base.evidence, attempt_count: 2 } },
    { evidence: { ...base.evidence, duplicate_active: true } },
    { scope: "UNKNOWN" },
    { scope: "FAM_RU" },
    { evidence: { ...base.evidence, source: "worker_queue", event_id: "123e4567-e89b-42d3-a456-426614174000" } },
  ]) assert.equal(authorizeStaffAction({ ...base, ...change }).allowed, false);
});

test("INSPECTOR enqueue requires a verified allowlisted signal and FAM_CURRENT scope", () => {
  const mapped = mapInspectorWarning({ severity: "high", code: "supabase_queue_failures", count: 3 });
  assert.deepEqual(mapped, {
    signal_code: "worker_queue_failure", source: "worker_queue",
    confirmed: true, source_verified: true, occurrences: 3,
  });
  const signal = { ...mapped, event_id: "github:45186664053:worker_queue_failure" };
  assert.equal(authorizeInspectorEnqueue(signal).allowed, true);
  for (const change of [
    { source: "github_actions" },
    { signal_code: "arbitrary_sql" },
    { confirmed: false },
    { source_verified: false },
    { occurrences: 1001 },
    { event_id: "missing" },
  ]) assert.equal(authorizeInspectorEnqueue({ ...signal, ...change }).allowed, false);
  assert.equal(authorizeInspectorEnqueue(signal, "FAM_RU").allowed, false);
  assert.equal(mapInspectorWarning({ severity: "medium", code: "supabase_queue_failures", count: 4 }), null);
});

test("Boss dispatch requires a validated queue-created task and stays within FAM_CURRENT", () => {
  const queued = { task_created: true, task_id: "123e4567-e89b-42d3-a456-426614174000" };
  assert.equal(authorizeBossQwenDispatch(queued, "worker_queue_failure").allowed, true);
  assert.equal(authorizeBossQwenDispatch({ ...queued, task_created: false }, "worker_queue_failure").allowed, false);
  assert.equal(authorizeBossQwenDispatch({ ...queued, task_id: "not-a-uuid" }, "worker_queue_failure").allowed, false);
  assert.equal(authorizeBossQwenDispatch(queued, "arbitrary_sql").allowed, false);
  assert.equal(authorizeBossQwenDispatch(queued, "worker_queue_failure", "FAM_RU").allowed, false);
});

test("each declared capability is role-specific and inspectable while runtime gates are explicit", () => {
  for (const [role, authority] of Object.entries(STAFF_AUTHORITY_CONTRACT)) {
    for (const action of authority.allowed_actions.filter((item) =>
      !["propose_reassign", "enqueue_allowlisted_signal", "dispatch_queued_qwen_task"].includes(item))) {
      assert.equal(authorizeStaffAction({ role, action, scope: "FAM_CURRENT" }).allowed, true, `${role}:${action}`);
    }
  }
  assert.equal(authorizeStaffAction({ role: "inspector", action: "enqueue_allowlisted_signal", scope: "FAM_CURRENT" }).allowed, false);
  assert.equal(authorizeStaffAction({ role: "arbiter", action: "dispatch_queued_qwen_task", scope: "FAM_CURRENT" }).allowed, false);
});


test("runtime control tower gates both the queue write and the Qwen workflow dispatch", () => {
  const source = readFileSync(new URL("../../scripts/fam-agent-governance.mjs", import.meta.url), "utf8");
  const enqueueGate = source.indexOf('authorizeInspectorEnqueue(selectedSignal, "FAM_CURRENT")');
  const enqueueWrite = source.indexOf("enqueueInspectorTask({", enqueueGate);
  assert.ok(enqueueGate >= 0 && enqueueWrite > enqueueGate, "INSPECTOR must pass authority before enqueue");

  const bossGate = source.indexOf('authorizeBossQwenDispatch(result, selectedSignal.signal_code, "FAM_CURRENT")');
  const dispatch = source.indexOf('"/actions/workflows/fam-codex-developer.yml/dispatches"', bossGate);
  const denial = source.indexOf("if (!bossGate.allowed)", bossGate);
  assert.ok(bossGate >= 0 && denial > bossGate && dispatch > denial, "Boss must gate Qwen dispatch after queue creation");
});

test("no staff role can self-approve, merge, deploy, widen access, or read private student data", () => {
  for (const role of Object.keys(STAFF_AUTHORITY_CONTRACT)) {
    for (const action of ["approve_own_change", "merge_pr", "deploy_production", "change_auth_or_roles", "read_student_data", "read_private_messages"]) {
      assert.equal(authorizeStaffAction({ role, action, scope: "FAM_CURRENT" }).allowed, false, `${role}:${action}`);
    }
  }
  assert.equal(authorizeStaffAction({ role: "unknown", action: "propose_feature", scope: "FAM_CURRENT" }).allowed, false);
});
