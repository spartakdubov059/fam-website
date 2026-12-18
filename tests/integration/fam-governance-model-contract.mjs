// Synthetic loopback inference: exercise the real runner without loading a model.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateClaimResponse } from "../../scripts/fam-agent-bridge.mjs";
import { validateAgentPatch } from "../../scripts/validate-local-agent-patch.mjs";

const path = "scripts/fam-agent-governance.mjs";
const first = readFileSync(path, "utf8").split("\n")[0];
const testPath = "tests/agent-integration/synthetic-governance-contract.test.mjs";
const patch = `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1 +1,2 @@
+// Synthetic contract fixture
 ${first}
diff --git a/${testPath} b/${testPath}
new file mode 100644
--- /dev/null
+++ b/${testPath}
@@ -0,0 +1 @@
+// Synthetic regression fixture
`;
const task = validateClaimResponse({ ok: true, task: {
  id: "00000000-0000-4000-8000-000000000001", task_key: "audit_agent_infrastructure",
  event_code: "ci_workflow_failure", page_area: "agent_infrastructure", occurrences: 1,
} });
const stages = [];
const server = createServer(async (req, res) => {
  try {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    const stage = request.response_format?.json_schema?.name;
    stages.push(stage);
    let response;
    if (stage === "fam_file_plan") response = {
      finding_status: "issue_found", files: [path], plan: "Synthetic governance contract test",
    };
    else if (stage === "fam_code_patch") response = {
      unified_diff: patch, root_cause: "Synthetic fixture only", evidence: [path + ":1: " + first],
    };
    else throw new Error("unexpected_model_stage");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(response) } }] }));
  } catch {
    res.writeHead(400); res.end();
  }
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(8080, "127.0.0.1", resolve);
});
const dir = mkdtempSync(join(process.env.RUNNER_TEMP || "/tmp", "fam-model-contract-"));
try {
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, RUNNER_TEMP: dir,
    FAM_TASK: task.prompt, FAM_TASK_KEY: task.task_key,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: process.cwd(),
  };
  const child = spawn(process.execPath, ["scripts/run-local-coder.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("synthetic_runner_timeout")); }, 60000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", code => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(result, 0, output.slice(-1500));
  assert.deepEqual(stages, ["fam_file_plan", "fam_code_patch"]);
  const summary = JSON.parse(readFileSync(join(dir, "fam-agent/summary.json"), "utf8"));
  const produced = readFileSync(join(dir, "fam-agent/fam-agent.patch"), "utf8");
  assert.equal(summary.patch_available, true);
  assert.equal(validateAgentPatch(produced, summary, task.task_key).requires_approval, true);
  console.log("FAM_GOVERNANCE_MODEL_CONTRACT_PASSED");
} finally {
  await new Promise(resolve => server.close(resolve));
}
