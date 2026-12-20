import test from "node:test";
import assert from "node:assert/strict";
import { summarizeStaffWorkflowRuns, fetchStaffWorkflowHealth, renderStaffWorkflowHealth } from "../../scripts/fam-staff-workflow-health.mjs";
const repo = "example/team", name = "FAM agent governance";
const run = (extra={}) => ({ name, id: 1, run_number: 1, run_attempt: 1, head_branch: "main",
  head_repository: {full_name: repo}, event: "schedule", status: "completed", conclusion: "success", ...extra });
const summary = (...runs) => summarizeStaffWorkflowRuns({workflow_runs: runs}, repo, name);
test("only latest trusted main run establishes a result", () => {
  assert.equal(summary(run({conclusion:"failure"})), "failed");
  assert.equal(summary(run({conclusion:"failure"}),run({id:2,run_number:2})), "success");
  assert.equal(summary(run({conclusion:"failure"}),run({id:2,run_number:2,status:"in_progress"})), "running");
  assert.equal(summary(run({head_repository:{full_name:"other/team"}}),run({event:"pull_request"})), "unavailable");
  assert.equal(summary(run(),run({id:2})), "unavailable");
  assert.equal(summary(run(),run({id:null,run_number:2})), "unavailable");
  assert.equal(summary(run({conclusion:"skipped"})), "unavailable");
});
test("missing sources remain unknown and reporting needs no model", async () => {
  let calls=0;
  const rows=await fetchStaffWorkflowHealth(async()=>{calls++; throw Error("offline");},repo);
  assert.equal(calls,4);
  assert.ok(rows.every(row=>row.state==="unavailable"));
  assert.match(renderStaffWorkflowHealth(rows),/нет подтверждения/);
  await assert.rejects(fetchStaffWorkflowHealth(()=>{}, "../bad"),/invalid_repository/);
});

test("a successful workflow cannot imply that the model ran", () => {
  const rows = [{role:"coder",state:"success",run_id:42}];
  const job = {name:"Локальная модель готовит исправление",steps:[{
    name:"Запустить локальную модель и подготовить patch",conclusion:"skipped"}]};
  assert.match(renderStaffWorkflowHealth(rows,[{id:42,jobs:[job]}]),/шаг модели пропущен/);
  assert.match(renderStaffWorkflowHealth(rows,[{id:41,jobs:[job]}]),/шаг модели не подтверждён/);
});
