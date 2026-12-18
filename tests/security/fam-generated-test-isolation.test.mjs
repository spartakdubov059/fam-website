import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("generated regression tests run without checkout credentials or host access", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/moderation-regression.yml", import.meta.url), "utf8");
  const isolated = workflow.split("- name: Run generated tests in an isolated container")[1]?.split("- name: Check Qwen bridge")[0];
  assert.ok(isolated);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(isolated, /git archive HEAD/);
  for (const flag of ["--network none", "--read-only", "--cap-drop ALL", "no-new-privileges",
    "--pids-limit 64", "--memory 512m", "--user 65534:65534", "readonly", ">/dev/null 2>&1"]) {
    assert.ok(isolated.includes(flag), flag);
  }
  assert.doesNotMatch(workflow.split("- name: Run generated tests in an isolated container")[0],
    /node --test[^\n]*agent-generated/);
});

test("CI actions use immutable commit references", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/moderation-regression.yml", import.meta.url), "utf8");
  const actions = [...workflow.matchAll(/uses: actions\/(?:checkout|setup-node)@([^\s]+)/g)];
  assert.equal(actions.length, 2);
  for (const action of actions) assert.match(action[1], /^[0-9a-f]{40}$/);
});
