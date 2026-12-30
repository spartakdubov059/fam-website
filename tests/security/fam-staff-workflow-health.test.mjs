import test from "node:test";
import assert from "node:assert/strict";
import { summarizeStaffWorkflowRuns, fetchStaffWorkflowHealth, renderStaffWorkflowHealth, staffWorkflowWarnings, staffRunFreshness } from "../../scripts/fam-staff-workflow-health.mjs";
const repo = "example/team", name = "FAM agent governance";
const run = (extra={}) => ({ name, id: 1, run_number: 1, run_attempt: 1, head_branch: "main",
  head_repository: {full_name: repo}, event: "schedule", status: "completed", conclusion: "success", ...extra });
const summary = (...runs) => summarizeStaffWorkflowRuns({workflow_runs: runs}, repo, name);
test("scheduled evidence has an explicit age and rejects missing or future timestamps", () => {
  const now = Date.parse("2026-12-28T07:00:00Z");
  assert.equal(staffRunFreshness({created_at:"2026-12-26T07:00:00Z"}, "governance", now), "recent");
  assert.equal(staffRunFreshness({created_at:"2026-12-26T06:59:59Z"}, "coder", now), "stale");
  assert.equal(staffRunFreshness({created_at:"2026-12-29T07:00:00Z"}, "coder", now), "unknown");
  assert.equal(staffRunFreshness({}, "coder", now), "unknown");
});
test("a recent push cannot hide an old scheduled run", async () => {
  const old = run({created_at:new Date(Date.now()-49*3600000).toISOString()});
  const push = run({id:2,run_number:2,event:"push",created_at:new Date().toISOString()});
  const rows = await fetchStaffWorkflowHealth(async () => ({workflow_runs:[push,old]}), repo);
  assert.equal(rows[0].state,"success");
  assert.equal(rows[0].freshness,"stale");
  assert.match(renderStaffWorkflowHealth(rows),/старше 48 часов/);
  const noSchedule = await fetchStaffWorkflowHealth(async () => ({workflow_runs:[push]}), repo);
  assert.equal(noSchedule[0].freshness,"unknown");
});
test("a failed schedule is observed separately and counted once", async () => {
  const scheduled = run({id:3,run_number:3,conclusion:"failure",created_at:new Date().toISOString()});
  const push = run({id:4,run_number:4,event:"push",created_at:new Date().toISOString()});
  const rows = await fetchStaffWorkflowHealth(async path => ({
    workflow_runs: path.includes("event=schedule") ? [scheduled] : [push],
  }), repo);
  assert.equal(rows[0].state,"success");
  assert.equal(rows[0].schedule_state,"failed");
  assert.match(renderStaffWorkflowHealth(rows),/плановый запуск завершился ошибкой/);
  assert.equal(staffWorkflowWarnings(rows).filter(x=>x.source_event_id==="ci:3:1").length,1);
  assert.equal(staffWorkflowWarnings([{...rows[0],freshness:"stale"}]).length,0);
});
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
  assert.equal(calls,5);
  assert.ok(rows.every(row=>row.state==="unavailable"));
  assert.match(renderStaffWorkflowHealth(rows),/нет подтверждения/);
  await assert.rejects(fetchStaffWorkflowHealth(()=>{}, "../bad"),/invalid_repository/);
});

test("a successful workflow cannot imply that the model ran", () => {
  const rows = [{role:"coder",state:"success",run_id:42,run_attempt:1}];
  const job = {name:"Локальная модель готовит исправление",steps:[{
    name:"Запустить локальную модель и подготовить patch",conclusion:"skipped"}]};
  assert.match(renderStaffWorkflowHealth(rows,[{id:42,run_attempt:1,jobs:[job]}]),/шаг модели пропущен/);
  assert.match(renderStaffWorkflowHealth(rows,[{id:41,run_attempt:1,jobs:[job]}]),/шаг модели не подтверждён/);
});

test("only verified failed main runs produce stable Inspector evidence", async () => {
  const { selectInspectorSignals } = await import("../../scripts/fam-agent-governance.mjs");
  const warnings = staffWorkflowWarnings([
    {role:"integration", state:"failed", run_id:1234, run_attempt:2},
    {role:"coder", state:"unavailable", run_id:99, run_attempt:1},
    {role:"unknown", state:"failed", run_id:42, run_attempt:1},
    {role:"moderation", state:"failed", run_id:0, run_attempt:1},
  ]);
  assert.equal(warnings.length, 1);
  assert.deepEqual(selectInspectorSignals(warnings, "500"), [
    {signal_code:"ci_workflow_failure", occurrences:1, event_id:"ci:1234:2"}
  ]);
  assert.deepEqual(selectInspectorSignals(warnings, "501"), selectInspectorSignals(warnings, "500"));
});

test("verified workflow warnings are collected before the Inspector dispatch decision", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../../scripts/fam-agent-governance.mjs", import.meta.url), "utf8");
  const collected = source.indexOf("warnings.push(...staffWorkflowWarnings(staffWorkflowHealth))");
  const selected = source.indexOf("selectedSignals = selectInspectorSignals(warnings");
  const dispatched = source.indexOf("const dispatchResult = await coordinateStaffDispatch");
  assert.ok(collected > 0 && selected > collected && dispatched > selected);
});

test("Boss reports a repeated failed step only with matching run evidence", async () => {
  const name = "FAM agent governance";
  const current = run({ name, workflow_id: 7, id: 12, run_number: 3, conclusion: "failure" });
  const success = run({ name, workflow_id: 7, id: 11, run_number: 2 });
  const prior = run({ name, workflow_id: 7, id: 10, run_number: 1, conclusion: "failure" });
  const jobs = [{ name: "checks", status: "completed", conclusion: "failure",
    steps: [{ name: "security", conclusion: "failure" }] }];
  const rows = await fetchStaffWorkflowHealth(async path => {
    if (path.includes("/attempts/")) return { jobs };
    if (path.includes("fam-agent-governance")) return { workflow_runs: [current, success, prior] };
    throw Error("unavailable");
  }, repo);
  assert.equal(rows[0].recurrence, "same_step_after_success");
  assert.match(renderStaffWorkflowHealth(rows), /тот же шаг снова упал/);
  assert.match(staffWorkflowWarnings(rows)[0].message, /Повторился сбой/);
  const unavailable = await fetchStaffWorkflowHealth(async path => {
    if (path.includes("/attempts/")) throw Error("offline");
    return { workflow_runs: [current, success, prior] };
  }, repo);
  assert.equal(unavailable[0].recurrence, "unknown");
  assert.doesNotMatch(renderStaffWorkflowHealth(unavailable), /тот же шаг снова упал/);
});

test("a rerun cannot supply model evidence for another attempt", () => {
  const rows = [{ role: "coder", state: "success", run_id: 42, run_attempt: 2 }];
  const job = { name: "Локальная модель готовит исправление", steps: [{
    name: "Запустить локальную модель и подготовить patch", conclusion: "success"
  }] };
  assert.match(renderStaffWorkflowHealth(rows, [{ id: 42, run_attempt: 1, jobs: [job] }]),
    /шаг модели не подтверждён/);
  assert.match(renderStaffWorkflowHealth(rows, [{ id: 42, run_attempt: 2, jobs: [job] }]),
    /шаг модели выполнен/);
});


test("watchdog is reported without creating a coder dispatch signal", async () => {
  const watchdog = run({name:"FAM staff schedule watchdog",id:55,run_number:5,
    conclusion:"failure",created_at:new Date().toISOString()});
  const rows = await fetchStaffWorkflowHealth(async path => ({
    workflow_runs: path.includes("fam-staff-schedule-watchdog") ? [watchdog] : []
  }),repo);
  const observed=rows.find(row=>row.role==="watchdog");
  assert.equal(observed.schedule_state,"failed");
  assert.match(renderStaffWorkflowHealth(rows),/Контроль расписания Босса.*ошибкой/);
  assert.deepEqual(staffWorkflowWarnings([observed]),[]);
});
