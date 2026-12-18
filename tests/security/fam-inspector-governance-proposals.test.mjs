import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAllowedAgentPath, validateAgentPatch } from "../../scripts/validate-local-agent-patch.mjs";
import { inspectStagedChanges } from "../../scripts/fam-verify-proposed-tests.mjs";

const key = "audit_agent_infrastructure";
const patch = path => `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1 +1 @@
-old
+new
`;
const governance = "scripts/fam-agent-governance.mjs";
const regression = "tests/agent-integration/governance.test.mjs";
const low = { risk: "low", requires_approval: false };

test("infrastructure proposals are bounded to governance and isolated regression tests", () => {
  assert.equal(isAllowedAgentPath(governance), false);
  assert.equal(isAllowedAgentPath(governance, key), true);
  assert.equal(isAllowedAgentPath(regression, key), true);
  for (const path of ["index.html", "scripts/fam-agent-bridge.mjs", "scripts/run-local-coder.mjs",
    ".github/workflows/fam-agent-governance.yml", "supabase/functions/x/index.ts",
    "tests/security/x.test.mjs", "tests/agent-integration/../security/x.test.mjs",
    "tests/agent-integration/x.mjs"]) assert.equal(isAllowedAgentPath(path, key), false, path);
  assert.throws(() => validateAgentPatch(patch(governance), low, key), /regression test/);
  assert.throws(() => validateAgentPatch(patch(governance) + patch("scripts/fam-agent-bridge.mjs"), low, key), /outside/);
  assert.equal(validateAgentPatch(patch(governance) + patch(regression), low, key).requires_approval, true);
});

test("governance changes require an executable isolated test", () => {
  const raw = path => `:100644 100644 aaaa bbbb M\0${path}\0`;
  assert.throws(() => inspectStagedChanges(raw(governance)), /requires_executable_regression/);
  assert.deepEqual(inspectStagedChanges(raw(governance) + raw(regression)), [regression]);
});

test("trusted QA receives the claimed key and enforces owner approval", () => {
  const workflow = readFileSync(".github/workflows/fam-codex-developer.yml", "utf8");
  assert.match(workflow, /id: safety\s+env:\s+FAM_TASK_KEY: \$\{\{ needs.generate.outputs.fam_task_key \}\}/);
  assert.match(workflow, /scripts\/fam-agent-governance.mjs\) has_behavior_code=true/);
  assert.match(workflow, /gh pr create --draft/);
  assert.doesNotMatch(workflow, /gh pr (?:merge|review --approve)/);
});

test("the bridge sends only the infrastructure proposal contract for INSPECTOR tasks", async () => {
  const { validateClaimResponse } = await import("../../scripts/fam-agent-bridge.mjs");
  const task = validateClaimResponse({ ok: true, task: {
    id: "00000000-0000-4000-8000-000000000001", task_key: key,
    event_code: "ci_workflow_failure", page_area: "agent_infrastructure", occurrences: 1,
  } });
  assert.deepEqual(task.contract.scope, [governance, "tests/agent-integration/*.test.mjs"]);
  assert.match(task.prompt, /PR только draft/);
  assert.throws(() => validateClaimResponse({ ok: true, task: {
    id: task.id, task_key: key, event_code: "owner_request", page_area: "agent_infrastructure", occurrences: 0,
  } }));
});

test("a real governance diff and new regression can be checked without modifying the checkout", async () => {
  const { spawnSync } = await import("node:child_process");
  const { randomUUID } = await import("node:crypto");
  const newPath = "tests/agent-integration/synthetic-" + randomUUID() + ".test.mjs";
  const first = readFileSync(governance, "utf8").split("\n")[0];
  const diff = `diff --git a/${governance} b/${governance}
--- a/${governance}
+++ b/${governance}
@@ -1 +1,2 @@
+// Synthetic regression check
 ${first}
diff --git a/${newPath} b/${newPath}
new file mode 100644
--- /dev/null
+++ b/${newPath}
@@ -0,0 +1 @@
+// Synthetic test fixture
`;
  assert.equal(validateAgentPatch(diff, low, key).requires_approval, true);
  const check = spawnSync("git", ["apply", "--check"], { input: diff, encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("the model policy grants the same narrow exception only to the trusted task type", () => {
  const policy = readFileSync(".github/prompts/fam-codex-developer.md", "utf8");
  const runner = readFileSync("scripts/run-local-coder.mjs", "utf8");
  assert.match(policy, /Единственное исключение для заранее подтверждённого типа audit_agent_infrastructure/);
  assert.match(policy, /Мост, workflow и права остаются запрещены/);
  assert.match(runner, /process\.env\.FAM_TASK_KEY === "audit_agent_infrastructure"/);
  assert.match(runner, /Тип задания не разрешает изменение scripts/);
});

test("governance tasks use the normal diff path so the regression can be included", () => {
  const runner = readFileSync("scripts/run-local-coder.mjs", "utf8");
  assert.match(runner, /const focusedFunction = process\.env\.FAM_TASK_KEY === "audit_agent_infrastructure" \? null/);
});
