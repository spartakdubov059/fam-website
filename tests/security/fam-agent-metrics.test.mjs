import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { summarizeAgentQueue, summarizeQwenRuns, makeReport } from "../../scripts/fam-agent-governance.mjs";
import { validateAgentMetricsResponse } from "../../scripts/fam-governance-bridge.mjs";

const migration = readFileSync(new URL("../../supabase/migrations/20261123031905_fam_agent_task_metrics.sql", import.meta.url), "utf8");
const recovery = readFileSync(new URL("../../supabase/migrations/20261123031859_fam_qwen_retry_recovery.sql", import.meta.url), "utf8");
const bridge = readFileSync(new URL("../../supabase/functions/fam-agent-coder-bridge/index.ts", import.meta.url), "utf8");

test("metrics endpoint accepts only fixed aggregate agent and task states", () => {
  const rows = validateAgentMetricsResponse({ ok: true, metrics: [
    { agent_key: "technical", status: "completed", count: 12 },
    { agent_key: "technical", status: "awaiting_approval", count: 2 },
    { agent_key: "legal", status: "completed", count: 1 },
    { agent_key: "integrator", status: "queued", count: 1 },
    { agent_key: "recruiter", status: "failed", count: 1 },
  ] });
  assert.deepEqual(rows, [
    { agent_key: "technical", status: "completed", count: 12 },
    { agent_key: "technical", status: "awaiting_approval", count: 2 },
    { agent_key: "legal", status: "completed", count: 1 },
    { agent_key: "integrator", status: "queued", count: 1 },
    { agent_key: "recruiter", status: "failed", count: 1 },
  ]);
  for (const metrics of [
    [{ agent_key: "technical", status: "completed", count: 1, payload: "private" }],
    [{ agent_key: "unknown", status: "completed", count: 1 }],
    [{ agent_key: "technical", status: "completed", count: "1" }],
    ...[null, false, "", -1, 0.5].map(count => [{ agent_key: "technical", status: "completed", count }]),
    [{ agent_key: "technical", status: "completed", count: 1 }, { agent_key: "technical", status: "completed", count: 1 }],
  ]) assert.throws(() => validateAgentMetricsResponse({ ok: true, metrics }));
  assert.match(bridge, /body\.action === "metrics" && Object\.keys\(body\)\.length === 1/);
  assert.match(bridge, /rpc\("get_fam_current_staff_task_metrics", \{\}\)/);
  assert.match(bridge, /validateStaffMetricRows\(await rpc/);
  assert.match(migration, /security invoker/i);
  assert.match(migration, /set search_path = ''/i);
  assert.match(migration, /revoke all on function public\.get_fam_agent_task_metrics[^;]+from public,anon,authenticated/i);
});

test("all distinct role and status groups fit without allowing duplicates", () => {
  const roles = ["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth", "legal", "integrator"];
  const statuses = ["queued", "claimed", "in_progress", "awaiting_approval", "blocked", "completed", "failed", "cancelled"];
  const metrics = roles.flatMap(agent_key => statuses.map(status => ({ agent_key, status, count: 1 })));
  assert.equal(validateAgentMetricsResponse({ ok: true, metrics }).length, 72);
  assert.throws(() => validateAgentMetricsResponse({ ok: true, metrics: [metrics[0], metrics[0]] }));
});

test("metrics distinguish no-task, analysis, generation, independent QA and PR", () => {
  const base = { status: "success", run_minutes: 14, created_at: "2026-11-23T00:00:00Z", updated_at: "2026-11-23T00:15:00Z" };
  const runs = summarizeQwenRuns([
    { ...base, id: 1, jobs: [{ name: "Локальная модель готовит исправление", conclusion: "success", started_at: base.created_at, completed_at: base.updated_at, steps: [{ name: "Очередь Qwen / no_task", conclusion: "success" }, { name: "Скачать бесплатную модель с лицензией Apache 2.0", conclusion: "skipped" }] }] },
    { ...base, id: 2, jobs: [{ name: "Локальная модель готовит исправление", conclusion: "success", started_at: base.created_at, completed_at: base.updated_at, steps: [{ name: "Запустить локальную модель и подготовить patch", conclusion: "success" }, { name: "Результат Qwen / patch_prepared", conclusion: "success" }] }, { name: "Независимая проверка без модели и секретов", conclusion: "success", steps: ["Проверить базовую ревизию и разрешённые файлы", "Выполнить полный набор регрессионных тестов",
      "Проверить синтаксис скриптов локального агента", "Проверить синтаксис встроенного JavaScript",
      "Выполнить предложенные регрессионные тесты"].map(name => ({ name, conclusion: "success" })) }, { name: "Подготовить PR без публикации", conclusion: "success", steps: [{ name: "Создать PR; публикация всегда требует решения владельца", conclusion: "success" },
      { name: "PR / создан #4242", conclusion: "success" }] }] },
  ]);
  assert.equal(runs.no_task, 1);
  assert.equal(runs.model_generated, 1);
  assert.equal(runs.qa_passed, 1);
  assert.equal(runs.qa_job_failed, 0);
  assert.equal(runs.pr_created, 1);
  const agents = summarizeAgentQueue([
    { agent_key: "technical", status: "completed", count: 2 },
    { agent_key: "technical", status: "failed", count: 1 },
    { agent_key: "technical", status: "in_progress", count: 1 },
    { agent_key: "technical", status: "awaiting_approval", count: 2 },
  ]);
  assert.deepEqual(agents, [{ agent: "technical", total: 6, completed: 2, failed: 1, blocked: 0, cancelled: 0, active: 1, awaiting_approval: 2 }]);
  const report = makeReport({ agentMetrics: agents, qwenMetrics: runs });
  assert.match(report, /анализ без patch 0/);
  assert.match(report, /QA job успешно 1/);
  assert.match(report, /ждут решения владельца 2/);
  assert.match(report, /техническим категориям очереди Supabase/);
  assert.match(report, /не подтверждают выполнение обязанностей каждого из девяти сотрудников/);
  assert.match(report, /runner-минуты/);
});

test("expired Qwen leases retry only within attempt limit and clear stale lifecycle", () => {
  assert.match(recovery, /t\.claimed_by = p_worker_id/);
  assert.match(recovery, /t\.attempt_count < t\.max_attempts/i);
  assert.match(recovery, /set status = 'queued'/);
  assert.match(recovery, /started_at = null/);
  assert.match(recovery, /result_summary = 'Ограниченное техническое задание принято локальным анализатором\.'/);
  assert.match(recovery, /for update skip locked/i);
  assert.match(recovery, /least\(greatest\(coalesce\(p_limit, 1\), 1\), 1\)/i);
  assert.doesNotMatch(recovery, /delete from private\.fam_agent_tasks/i);
});


test("green QA jobs with skipped, missing or duplicate required checks do not count", () => {
  const names = ["Проверить базовую ревизию и разрешённые файлы",
    "Выполнить полный набор регрессионных тестов", "Проверить синтаксис скриптов локального агента",
    "Проверить синтаксис встроенного JavaScript", "Выполнить предложенные регрессионные тесты"];
  const steps = names.map(name => ({ name, conclusion: "success" }));
  const run = qaSteps => ({ jobs: [
    { name: "Локальная модель готовит исправление", steps: [
      { name: "Запустить локальную модель и подготовить patch", conclusion: "success" },
      { name: "Результат Qwen / patch_prepared", conclusion: "success" }] },
    { name: "Независимая проверка без модели и секретов", conclusion: "success", steps: qaSteps },
    { name: "Подготовить PR без публикации", steps: [
      { name: "Создать PR; публикация всегда требует решения владельца", conclusion: "success" }] },
  ] });
  assert.equal(summarizeQwenRuns([run(steps)]).qa_passed, 1);
  for (const bad of [undefined, steps.slice(1), [...steps, steps[0]],
    steps.map((step, i) => i === 1 ? {...step, conclusion: "skipped"} : step)]) {
    const metrics = summarizeQwenRuns([run(bad)]);
    assert.equal(metrics.qa_passed, 0);
    assert.equal(metrics.pr_created, 0);
  }
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  for (const name of names) assert.ok(workflow.includes("name: " + name));
});


test("partial PR evidence never claims there are no open PRs", () => {
  const partial = makeReport({ pullGovernance: [], limited: true });
  assert.match(partial, /полный список не подтверждён/);
  assert.doesNotMatch(partial, /(?:^|\n)Открытых PR нет\./);
  assert.match(makeReport({ pullGovernance: [], limited: false }), /(?:^|\n)Открытых PR нет\./);
});
