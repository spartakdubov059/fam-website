import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import {
  REPORT_MARKER,
  findDisputes,
  inspectAgents,
  proposeRecruitment,
  makeReport,
  formatDailyReportTiming,
  summarizeQwenRuns,
  summarizeAgentQueue,
  summarizeStaffCoverage,
  summarizePullRequestGovernance,
  fetchPullRequestGovernance,
  inspectPostMerge,
  publishIssue,
} from "../../scripts/fam-agent-governance.mjs";

const NOW = Date.parse("2026-11-13T19:00:00Z");
const earlier = (days) => new Date(NOW - days * 86_400_000).toISOString();

test("daily report distinguishes preparation time, schedule delay and stale source", () => {
  const at = Date.parse("2026-12-20T10:26:00Z");
  const late = formatDailyReportTiming({ now: at, scheduled: true, latestReportDate: "2026-12-19" });
  assert.match(late, /13:26 МСК/);
  assert.match(late, /386/);
  assert.match(late, /отстаёт/);
  assert.match(formatDailyReportTiming({ now: at, latestReportDate: null }), /нет подтверждения/);
  assert.match(formatDailyReportTiming({ now: at, latestReportDate: "2026-12-21" }), /из будущего/);
  assert.match(formatDailyReportTiming({ now: Date.parse("2026-12-20T22:00:00Z"), scheduled: true }), /до целевого/);
});

test("daily report does not call a dated snapshot fresh without a valid generation time", () => {
  const options = { now: Date.parse("2026-12-20T10:26:00Z"), latestReportDate: "2026-12-20" };
  assert.match(formatDailyReportTiming(options), /время формирования не подтверждено/);
  assert.match(formatDailyReportTiming({ ...options, latestGeneratedAt: "2026-12-17T10:00:00Z" }), /устарела/);
  assert.match(formatDailyReportTiming({ ...options, latestGeneratedAt: "2026-12-21T10:00:00Z" }), /из будущего/);
  assert.match(formatDailyReportTiming({ ...options, latestGeneratedAt: "2026-12-19T23:59:00Z" }), /не совпадает/);
  assert.match(formatDailyReportTiming({ ...options, latestGeneratedAt: "2026-12-20T04:00:00.000Z" }), /за текущую дату/);
});

test("advisor recommends investigation from validated queue categories without inventing staff performance", () => {
  const rows = [
    { agent: "technical", completed: 8, failed: 4 },
    { agent: "quality", completed: 20, failed: 3 },
    { agent: "moderation", completed: 0, failed: 2 },
    { agent: "unknown", completed: 0, failed: 99 },
    { agent: "database", completed: -1, failed: 10 },
    { agent: "technical", completed: 0, failed: 100 },
  ];
  const proposals = proposeRecruitment({ agentMetrics: rows });
  assert.deepEqual(proposals.map(p => p.key), ["queue_quality_technical"]);
  assert.match(proposals[0].recommendation, /накопительные/);
  assert.match(proposals[0].permissions, /без изменения прав/);
  assert.deepEqual(proposeRecruitment({ agentMetrics: null }), []);
});

test("Qwen retry recovery is restricted to recent infrastructure signals and retires stale queue entries", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261123202252_fam_qwen_retry_scope_and_stale_queue.sql", import.meta.url), "utf8");
  assert.match(migration, /task_key'='audit_agent_infrastructure/);
  assert.match(migration, /created_at >= pg_catalog\.now\(\)-interval '7 days'/);
  assert.match(migration, /status='queued' and t\.created_at < pg_catalog\.now\(\)-interval '7 days'/);
  assert.match(migration, /age of queue|устарело в очереди/);
  assert.ok(migration.indexOf("if p_worker_id is distinct") < migration.indexOf("with stale_queued"));
});

test("Qwen model failures are retried only within the configured attempt budget", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261123201531_fam_qwen_bounded_failure_retry.sql", import.meta.url), "utf8");
  assert.match(migration, /status='failed'[\s\S]*?result_summary='Локальный анализатор завершился с ошибкой\.'/);
  assert.match(migration, /attempt_count<t\.max_attempts/);
  assert.match(migration, /status='queued'[\s\S]*?retry_scheduled/);
  assert.match(migration, /active\.status in \('queued','claimed','in_progress'\)/);
  assert.ok(migration.indexOf("if p_worker_id is distinct") < migration.indexOf("with retryable_failures"));
});

test("Qwen workflow requires explicit approval before trusted automatic dispatch", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const generateJob = workflow.split("  generate:")[1]?.split("  verify:")[0] ?? "";
  assert.match(generateJob, /github\.actor == 'spartakdubov059'/);
  assert.match(generateJob, /vars\.FAM_QWEN_AUTONOMY_APPROVED == 'true'/);
  assert.match(generateJob, /github\.event_name == 'workflow_dispatch'/);
  assert.match(generateJob, /inputs\.confirm_experimental_qwen == true/);
  const inferenceSetup = generateJob.split("INFERENCE_HOME=")[1]?.split("HEARTBEAT_PID=")[0] ?? "";
  assert.match(inferenceSetup, /sudo -u fam-inference env -i/);
  assert.doesNotMatch(inferenceSetup, /pushd|popd/);
});

test("runtime smoke test has a separate seven-day deduplication key", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../../supabase/migrations/20261123204308_fam_qwen_runtime_smoke_dedupe.sql", import.meta.url), "utf8");
  const governanceScript = readFileSync(new URL("../../scripts/fam-agent-governance.mjs", import.meta.url), "utf8");
  assert.match(workflow, /synthetic_qwen_runtime_smoke/);
  assert.match(governanceScript, /"runtime_smoke:"/);
  assert.match(migration, /p_event_id like 'runtime_smoke:%'/);
  assert.match(migration, /interval '7 days'/);
  assert.match(migration, /'scheduled_audit',false,[\s\S]*?\),\s*2\s*\)/);
});

test("ARBITER detects only real code-file overlaps, not docs noise", () => {
  const found = findDisputes([
    { number: 2, files: ["docs/README.md", "index.html", "supabase/functions/f.ts"] },
    { number: 1, files: ["docs/README.md", "index.html", "supabase/functions/f.ts"] },
    { number: 3, files: ["docs/README.md"] },
  ]);
  assert.deepEqual(found, [{
    prs: [1, 2],
    files: ["index.html", "supabase/functions/f.ts"],
    highRisk: true,
  }]);
});

test("ARBITER skips incomplete file lists and missing data", () => {
  assert.deepEqual(findDisputes([
    { number: 1, files: null },
    { number: 2, files: ["index.html"] },
  ]), []);
});

test("INSPECTOR distinguishes repeated failures from a normal idle queue", () => {
  const normal = inspectAgents({ pulls: [], coderRuns: [], now: NOW });
  assert.deepEqual(normal, []);
  const failingRuns = [1, 2, 3].map((n) => ({
    id: n, created_at: earlier(n), status: "completed", conclusion: "failure",
  }));
  const found = inspectAgents({ pulls: [], coderRuns: failingRuns, now: NOW });
  assert.ok(found.some((w) => w.code === "repeated_failures" && w.count === 3));
  assert.equal(found.some((w) => w.code === "no_recent_run"), false);
  const recovered = inspectAgents({ now: NOW, coderRuns: [
    { created_at: earlier(0.5), status: "completed", conclusion: "success" }, ...failingRuns,
  ] });
  assert.ok(!recovered.some(w => w.code === "repeated_failures"));
});

test("INSPECTOR respects the full workflow time budget and ignores future timestamps", () => {
  const running = minutes => ({ status: "in_progress", created_at: new Date(NOW - minutes * 60_000).toISOString() });
  const hasStuck = run => inspectAgents({ now: NOW, coderRuns: [run] }).some(w => w.code === "stuck_runs");
  assert.equal(hasStuck(running(185)), false);
  assert.equal(hasStuck(running(276)), true);
  assert.equal(hasStuck(running(-10)), false);
  assert.equal(hasStuck({ ...running(200), status: "queued" }), true);
});

test("INSPECTOR does not treat a draft PR awaiting approval as agent failure", () => {
  const found = inspectAgents({
    pulls: [
      { number: 5, draft: true, updated_at: earlier(9) },
      { number: 6, draft: false, updated_at: earlier(5) },
    ],
    coderRuns: [],
    now: NOW,
  });
  assert.deepEqual(found.filter((w) => w.code === "stale_prs")[0].prs, [6]);
});

test("INSPECTOR detects stuck runs and a missing schedule separately", () => {
  const found = inspectAgents({
    now: NOW,
    coderRuns: [
      { id: 11, created_at: earlier(3), status: "in_progress", conclusion: null },
    ],
  });
  assert.ok(found.some((w) => w.code === "stuck_runs"));
  assert.ok(found.some((w) => w.code === "no_recent_run"));
});

test("Advisor proposes improvements to existing roles only for demonstrated gaps", () => {
  assert.deepEqual(proposeRecruitment(), []);
  assert.deepEqual(proposeRecruitment({ disputes: [{}, {}], warnings: [] }), []);
  const proposed = proposeRecruitment({
    disputes: [{ prs: [1, 2] }, { prs: [2, 3] }, { prs: [1, 3] }],
    warnings: [
      { code: "repeated_failures", count: 3 },
      { code: "stale_prs", count: 4 },
    ], qwenMetrics: { qa_job_failed: 2 }, deadlines: [{ expired_leases: 1 }],
  });
  assert.deepEqual(proposed.map((p) => p.key),
    ["integration_workflow", "coder_qa_recovery", "qa_feedback", "lease_recovery_review"]);
  assert.ok(proposed.every((p) => /без /i.test(p.permissions) && p.recommendation));
  assert.deepEqual(proposeRecruitment({
    disputes: [{ prs: [1, 2] }, { prs: [2, 1] }, { prs: [1, 2] }],
    warnings: [{ code: "repeated_failures", count: 1 }], qwenMetrics: { qa_job_failed: 1 },
  }), []);
});

test("Report escapes untrusted GitHub metadata and clarifies human authority", () => {
  const report = makeReport({
    now: NOW,
    count: 2,
    limited: true,
    disputes: [{
      prs: [1, 2], files: ["src/<script>alert(1)</script>.js"], highRisk: false,
    }],
    warnings: [],
    proposals: [],
  });
  assert.ok(report.includes(REPORT_MARKER));
  assert.ok(!report.includes("<script>"));
  assert.ok(report.includes("отчёт неполный"));
  assert.ok(report.includes("одобрения владельца"));
  assert.ok(report.includes("#1 ↔ #2"));
});

test("Boss report runs at 07:00 Moscow time and is persisted even without alerts", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  const script = readFileSync(new URL("../../scripts/fam-agent-governance.mjs", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../../docs/FAM_AGENT_GOVERNANCE.md", import.meta.url), "utf8");
  assert.match(workflow, /cron:\s*"0 4 \* \* \*"/);
  assert.match(workflow, /04:00 UTC = 07:00 Moscow time/);
  assert.match(docs, /04:00 UTC \(07:00 МСК\)/);
  assert.doesNotMatch(docs, /04:45 UTC|07:45 МСК/);
  assert.match(script, /await publishIssue\(report, token\)/);
  assert.match(docs, /даже в тихий день/);
  assert.doesNotMatch(script, /if \(disputes\.length \|\| warnings\.length \|\| proposals\.length\)\s*\{[\s\S]*?publishIssue/);
});

test("staff coverage lists nine approved roles and marks disconnected sources as no data", () => {
  const qwenMetrics = summarizeQwenRuns([{
    created_at: "2026-11-13T10:00:00Z",
    jobs: [
      { name: "Локальная модель готовит исправление", conclusion: "success", started_at: "2026-11-13T10:00:00Z", completed_at: "2026-11-13T10:02:00Z", steps: [{ name: "Запустить локальную модель и подготовить patch", conclusion: "success" }] },
      { name: "Независимая проверка без модели и секретов", conclusion: "failure" },
    ],
  }]);
  const coverage = summarizeStaffCoverage({
    warnings: [], disputes: [], proposals: [], pullGovernance: [], queueLink: "connected",
    qwenMetrics, limited: false, deploymentAuditAvailable: true,
  });
  assert.equal(coverage.length, 9);
  assert.deepEqual(coverage.map((item) => item.key), [
    "arbiter", "inspector", "legal", "qwen", "qa", "integrator", "recruiter", "moderator", "development_advisor",
  ]);
  assert.equal(coverage.find((item) => item.key === "qa").status, "evidence_found");
  assert.match(coverage.find((item) => item.key === "qa").detail, /ошибка QA job: 1/);
  for (const key of ["legal", "moderator", "development_advisor"]) {
    assert.equal(coverage.find((item) => item.key === key).status, "no_data");
  }
  const report = makeReport({ staffCoverage: coverage, qwenMetrics });
  assert.match(report, /Область отчёта: FAM_CURRENT/);
  assert.match(report, /не доказательство, что каждый сотрудник получил отдельное поручение/);
  assert.match(report, /Надзиратель: нет данных/);
  assert.match(report, /QA job с ошибкой 1/);
  assert.doesNotMatch(report, /FAM_RU/);
});

test("incomplete sources do not let Advisor or Inspector claim no findings", () => {
  const coverage = summarizeStaffCoverage({
    warnings: [], disputes: [], proposals: [], pullGovernance: [],
    queueLink: "unavailable", qwenMetrics: null, limited: true, deploymentAuditAvailable: false,
  });
  assert.equal(coverage.find((item) => item.key === "inspector").status, "no_data");
  assert.equal(coverage.find((item) => item.key === "recruiter").status, "no_data");
  assert.equal(coverage.find((item) => item.key === "integrator").status, "partial");
});

test("executive summary distinguishes missing evidence and pending owner decisions", () => {
  const missing = makeReport({ staffCoverage: null });
  assert.match(missing, /Частичные или отсутствующие подтверждения ролей: Босс, Проверяющий/);
  assert.match(missing, /Ожидающие решения по PR не проверены/);
  const coverage = summarizeStaffCoverage();
  const report = makeReport({
    staffCoverage: coverage,
    pullGovernance: [
      { number: 1, owner_review: "pending" }, { number: 2, owner_review: "approved" },
      { number: 3, owner_review: "draft" }, { number: 4, owner_review: "unknown" },
    ],
  });
  assert.match(report, /PR в проверенной выборке — ожидают решения: 1; черновики: 1; решение неизвестно: 1/);
  assert.ok(report.indexOf("## Кратко для владельца") < report.indexOf("## ARBITER"));
});

test("executive summary separates completed tasks, QA and deployment and prioritizes alerts", () => {
  const report = makeReport({
    queueLink: "connected", agentMetrics: [{ agent: "quality", completed: 3 }],
    qwenMetrics: { model_generated: 2, qa_passed: 1, pr_created: 1 },
    warnings: [
      { severity: "low", message: "низкий сигнал" },
      { severity: "high", message: "критический сигнал" },
      { severity: "medium", message: "средний сигнал" },
    ],
    pullGovernance: [{ number: 42, owner_review: "pending" }, { number: 43, owner_review: "approved" }],
  });
  const summary = report.split("## ARBITER")[0];
  assert.match(summary, /завершено задач: 3/);
  assert.match(summary, /патчей 2, прошли QA 1, новых подтверждённых PR 1/);
  assert.match(summary, /Публикация этими числами не подтверждается/);
  assert.ok(summary.indexOf("критический сигнал") < summary.indexOf("низкий сигнал"));
  assert.match(summary, /PR для проверки владельцем: #42/);
  assert.doesNotMatch(summary, /#43/);
  const disconnected = makeReport({ queueLink: "unavailable", agentMetrics: [{ completed: 9 }] }).split("## ARBITER")[0];
  assert.match(disconnected, /Число завершённых задач очереди не подтверждено/);
});

test("daily report reuses its issue after paginating past 100 open repository items", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  const calls = [];
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ number: index + 1, pull_request: {}, body: "" }));
  const reportIssue = { number: 900, title: "FAM: контроль конфликтов, работоспособности и найма агентов",
    user: { login: "spartakdubov059" }, body: REPORT_MARKER + "\\nold report" };
  firstPage[0] = { ...reportIssue, number: 1, user: { login: "untrusted-user" } };
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/issues?state=open&per_page=100&page=1")) {
      return { ok: true, status: 200, json: async () => firstPage };
    }
    if (url.endsWith("/issues?state=open&per_page=100&page=2")) {
      return { ok: true, status: 200, json: async () => [reportIssue] };
    }
    if (url.endsWith("/issues/900") && options.method === "PATCH") {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    throw new Error("Unexpected GitHub request in test");
  };
  try {
    const result = await publishIssue("new daily report", "test-token", fakeFetch);
    assert.equal(result, "Обновлена задача #900");
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url.endsWith("page=1"), true);
    assert.equal(calls[1].url.endsWith("page=2"), true);
    assert.equal(calls[2].options.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[2].options.body), { body: "new daily report" });
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
});

test("daily report refuses ambiguous trusted issues without writing", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "example/repo";
  let writes = 0;
  const issue = { title: "FAM: контроль конфликтов, работоспособности и найма агентов",
    body: REPORT_MARKER, user: { login: "github-actions[bot]" } };
  try {
    await assert.rejects(() => publishIssue("report", "test-token", async (_url, options) => {
      if (options.method) writes++;
      return { ok: true, status: 200, json: async () => [{ ...issue, number: 1 }, { ...issue, number: 2 }] };
    }), /несколько доверенных отчётов/);
    assert.equal(writes, 0);
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
});

test("Integrator records exact-head checks and a review by a non-author owner", () => {
  const sha = "a".repeat(40);
  const rows = summarizePullRequestGovernance({
    pulls: [{ number: 31, draft: false, user: { login: "contributor" }, head: { sha } }],
    checksByPull: { "31": { runs: [{ status: "completed", conclusion: "success" }] } },
    statusesByPull: { "31": { state: "success", total_count: 1 } },
    reviewsByPull: { "31": { items: [{ user: { login: "spartakdubov059" }, state: "APPROVED", commit_id: sha }] } },
    ownerLogin: "spartakdubov059",
  });
  assert.deepEqual(rows[0], { number: 31, ci_status: "passed", failed_checks: 0, running_checks: 0, owner_review: "approved" });
  assert.match(makeReport({ pullGovernance: rows, limited: true }), /Проверено PR в выборке: 1 \(проверены не все открытые PR\)/);
  assert.match(makeReport({ pullGovernance: rows }), /не дают права на merge или публикацию/);
});

test("Integrator reads exact-head owner command when the owner authored the PR", () => {
  const sha = "d".repeat(40);
  const rows = summarizePullRequestGovernance({
    pulls: [{ number: 34, draft: false, user: { login: "SpartakDubov059" }, head: { sha } }],
    checksByPull: { "34": { runs: [{ status: "completed", conclusion: "success" }] } },
    ownerCommentsByPull: { "34": { items: [
      { user: { login: "random-reviewer" }, body: "FAM-OWNER-APPROVED " + sha, created_at: "2026-12-04T10:00:00Z" },
      { user: { login: "spartakdubov059" }, body: "FAM-OWNER-APPROVED " + "e".repeat(40), created_at: "2026-12-04T10:01:00Z" },
      { user: { login: "SPARTAKDUBOV059" }, body: "FAM-OWNER-APPROVED " + sha, created_at: "2026-12-04T10:02:00Z" },
    ] } },
    ownerLogin: "spartakdubov059",
  });
  assert.equal(rows[0].owner_review, "approved");
});

test("Integrator does not treat an owner-authored review as approval for the author's own PR", () => {
  const sha = "f".repeat(40);
  const rows = summarizePullRequestGovernance({
    pulls: [{ number: 35, draft: false, user: { login: "spartakdubov059" }, head: { sha } }],
    reviewsByPull: { "35": { items: [{ user: { login: "spartakdubov059" }, state: "APPROVED", commit_id: sha }] } },
    ownerCommentsByPull: { "35": { items: [] } },
    ownerLogin: "spartakdubov059",
  });
  assert.equal(rows[0].owner_review, "pending");
});

test("Integrator records explicit owner rejection separately and fails closed on incomplete comments", () => {
  const sha = "9".repeat(40);
  const rejected = summarizePullRequestGovernance({
    pulls: [{ number: 36, draft: false, user: { login: "spartakdubov059" }, head: { sha } }],
    ownerCommentsByPull: { "36": { items: [{ user: { login: "spartakdubov059" }, body: "FAM-OWNER-REJECTED " + sha, created_at: "2026-12-04T10:00:00Z" }] } },
    ownerLogin: "spartakdubov059",
  });
  assert.equal(rejected[0].owner_review, "rejected");
  assert.match(makeReport({ pullGovernance: rejected }), /отклонены 1/);
  const incomplete = summarizePullRequestGovernance({
    pulls: [{ number: 37, draft: false, user: { login: "spartakdubov059" }, head: { sha } }],
    ownerCommentsByPull: { "37": { items: [], incomplete: true } },
    ownerLogin: "spartakdubov059",
  });
  assert.equal(incomplete[0].owner_review, "unknown");
  assert.match(makeReport({ pullGovernance: incomplete }), /не удалось проверить 1/);
});

test("Integrator keeps skipped-only checks and incomplete approval history unknown", () => {
  const sha = "b".repeat(40);
  const rows = summarizePullRequestGovernance({
    pulls: [{ number: 32, draft: false, head: { sha } }],
    checksByPull: { "32": { runs: [{ status: "completed", conclusion: "skipped" }] } },
    statusesByPull: { "32": { state: "success", total_count: 1 } },
    reviewsByPull: { "32": { items: [{ user: { login: "owner" }, state: "APPROVED", commit_id: sha }], incomplete: true } },
    ownerLogin: "owner",
  });
  assert.deepEqual(rows[0], { number: 32, ci_status: "unknown", failed_checks: 0, running_checks: 0, owner_review: "unknown" });
});

test("Integrator fetches checks, reviews and owner comments without using comment text in reports", async () => {
  const previous = process.env.GITHUB_REPOSITORY; process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  const sha = "c".repeat(40); const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.endsWith("/commits/" + sha + "/check-runs?per_page=100")) return { ok: true, status: 200, json: async () => ({ total_count: 1, check_runs: [{ status: "completed", conclusion: "success" }] }) };
    if (url.endsWith("/commits/" + sha + "/status")) return { ok: true, status: 200, json: async () => ({ state: "success", total_count: 1, statuses: [] }) };
    if (url.endsWith("/pulls/33/reviews?per_page=100")) return { ok: true, status: 200, json: async () => [] };
    if (url.endsWith("/issues/33/comments?per_page=100")) return { ok: true, status: 200, json: async () => [{ user: { login: "spartakdubov059" }, body: "FAM-OWNER-APPROVED " + sha, created_at: "2026-12-04T10:00:00Z" }] };
    throw new Error("unexpected API request");
  };
  try {
    const rows = await fetchPullRequestGovernance([{ number: 33, draft: false, user: { login: "spartakdubov059" }, head: { sha } }], "test-token", fakeFetch);
    assert.equal(rows[0].owner_review, "approved"); assert.equal(calls.length, 4);
    const report = makeReport({ pullGovernance: rows });
    assert.doesNotMatch(report, new RegExp(sha));
  } finally { if (previous === undefined) delete process.env.GITHUB_REPOSITORY; else process.env.GITHUB_REPOSITORY = previous; }
});

test("INSPECTOR flags failed post-merge workflows without triggering rollback", () => {
  const run = { path: ".github/workflows/ci.yml", head_branch: "main", status: "completed", event: "push", created_at: earlier(1) };
  const warnings = inspectPostMerge({ runs: [{ ...run, conclusion: "failure" }], now: NOW });
  assert.equal(warnings[0].code, "postmerge_workflow_failure");
  assert.deepEqual(inspectPostMerge({ runs: [{ ...run, conclusion: "success" }], now: NOW }), []);
  assert.equal(typeof summarizeQwenRuns, "function");
  assert.equal(typeof summarizeAgentQueue, "function");
});

test("post-merge recovery requires a later successful completed run of the same workflow", () => {
  const run = { path: "ci.yml", head_branch: "main", status: "completed", event: "push" };
  const failure = { ...run, conclusion: "failure", created_at: earlier(2) };
  const success = { ...run, conclusion: "success", created_at: earlier(1) };
  assert.deepEqual(inspectPostMerge({ runs: [failure, success], now: NOW }), []);
  for (const unrelated of [
    { ...success, path: "other.yml" }, { ...success, head_branch: "other" },
    { ...success, status: "in_progress" }, { ...success, conclusion: "cancelled" },
    { ...success, created_at: new Date(NOW + 1000).toISOString() },
  ]) {
    assert.equal(inspectPostMerge({ runs: [failure, unrelated], now: NOW })[0].count, 1);
  }
  const ambiguous = inspectPostMerge({ runs: [failure, { ...failure, conclusion: "success" }], now: NOW });
  assert.equal(ambiguous[0].code, "postmerge_evidence_ambiguous");
});

test("Qwen outcome metrics require a single successful fixed-code marker", () => {
  const run = (steps, extra = []) => ({
    created_at: "2026-12-17T10:00:00Z",
    jobs: [{ name: "Локальная модель готовит исправление", conclusion: "success",
      steps: [{ name: "Запустить локальную модель и подготовить patch", conclusion: "success" }, ...steps] }, ...extra],
  });
  const marker = (code, conclusion = "success") => ({ name: "Результат Qwen / " + code, conclusion });
  const metrics = summarizeQwenRuns([
    run([marker("no_issue")]),
    run([marker("patch_prepared")], [{ name: "Независимая проверка без модели и секретов", conclusion: "failure" }]),
    run([marker("blocked")]), run([marker("needs_research")]), run([]),
    run([marker("no_issue"), marker("patch_prepared")]), run([marker("no_issue", "skipped")]),
  ]);
  assert.equal(metrics.model_no_patch, 1);
  assert.equal(metrics.model_generated, 1);
  assert.equal(metrics.qa_passed, 0);
  assert.equal(metrics.qa_job_failed, 1);
  assert.equal(metrics.model_blocked, 1);
  assert.equal(metrics.model_needs_research, 1);
  assert.equal(metrics.model_unknown, 3);
});

test("PR metrics require the actual successful creation step, even if later reporting fails", async () => {
  const { readFile } = await import("node:fs/promises");
  const workflow = await readFile(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const job = "Подготовить PR без публикации";
  const step = "Создать PR; публикация всегда требует решения владельца";
  assert.ok(workflow.includes("name: " + job));
  assert.ok(workflow.includes("name: " + step));
  const run = (name, conclusion, steps, outcome = "patch_prepared", qa = "success") => ({ jobs: [
    { name: "Локальная модель готовит исправление", conclusion: "success", steps: [
      { name: "Запустить локальную модель и подготовить patch", conclusion: "success" },
      { name: "Результат Qwen / " + outcome, conclusion: "success" },
    ] },
    { name: "Независимая проверка без модели и секретов", conclusion: qa, steps: ["Проверить базовую ревизию и разрешённые файлы", "Выполнить полный набор регрессионных тестов",
      "Проверить синтаксис скриптов локального агента", "Проверить синтаксис встроенного JavaScript",
      "Выполнить предложенные регрессионные тесты"].map(name => ({ name, conclusion: "success" })) },
    { name, conclusion, steps },
  ] });
  const created = { name: step, conclusion: "success" };
  const metrics = summarizeQwenRuns([
    run(job, "success", [created]),
    run(job, "failure", [created, { name: "Отчёт", conclusion: "failure" }]),
    run(job, "success", []),
    run(job, "failure", [{ ...created, conclusion: "failure" }]),
    run("Подготовить PR и проверить исправление без публикации", "success", [created]),
    run(job, "success", [created], "no_issue"),
    run(job, "success", [created], "patch_prepared", "failure"),
    run(job, "success", [created], "invalid"),
  ]);
  assert.equal(metrics.pr_created, 0); // legacy runs have no new-creation marker
  assert.equal(metrics.pr_prepared, 2);
  assert.equal(metrics.qa_passed, 5);
});

test("PR creation and recording are separate verified stages", async () => {
  const workflow = await import("node:fs/promises").then(fs => fs.readFile(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8"));
  const recordJob = "Записать проверенную ссылку PR";
  const recordStep = "Сверить точную ревизию PR и записать ссылку";
  assert.ok(workflow.includes("name: " + recordJob) && workflow.includes("name: " + recordStep));
  const jobs = [
    { name: "Локальная модель готовит исправление", steps: [
      { name: "Запустить локальную модель и подготовить patch", conclusion: "success" },
      { name: "Результат Qwen / patch_prepared", conclusion: "success" }] },
    { name: "Независимая проверка без модели и секретов", conclusion: "success",
      steps: ["Проверить базовую ревизию и разрешённые файлы", "Выполнить полный набор регрессионных тестов",
        "Проверить синтаксис скриптов локального агента", "Проверить синтаксис встроенного JavaScript",
        "Выполнить предложенные регрессионные тесты"].map(name => ({ name, conclusion: "success" })) },
    { name: "Подготовить PR без публикации", steps: [
      { name: "Создать PR; публикация всегда требует решения владельца", conclusion: "success" }] },
  ];
  const prepared = jobs[2];
  const created = { ...prepared, steps: [...prepared.steps, { name: "PR / создан #4242", conclusion: "success" }] };
  assert.equal(summarizeQwenRuns([{ jobs: [...jobs.slice(0, 2), created] },
    { jobs: [...jobs.slice(0, 2), created] }]).pr_created, 1);
  const record = { name: recordJob, steps: [{ name: recordStep, conclusion: "success" }] };
  assert.equal(summarizeQwenRuns([{ jobs }]).pr_created, 0);
  assert.equal(summarizeQwenRuns([{ jobs }]).pr_prepared, 1);
  assert.equal(summarizeQwenRuns([{ jobs }]).pr_recorded, 0);
  assert.equal(summarizeQwenRuns([{ jobs: [...jobs, record] }]).pr_recorded, 1);
  assert.equal(summarizeQwenRuns([{ jobs: [...jobs, record, record] }]).pr_recorded, 0);
  assert.equal(summarizeQwenRuns([{ jobs: [...jobs, { ...record, steps: [
    { name: recordStep, conclusion: "failure" }] }] }]).pr_recorded, 0);
});

test("coder outcome exports only consistent fixed codes", async () => {
  const { classifyCoderOutcome } = await import("../../scripts/fam-coder-outcome.mjs");
  const { buildAgentReport } = await import("../../scripts/fam-agent-report.mjs");
  const noIssue = buildAgentReport({ finding_status: "no_issue" });
  const patch = buildAgentReport({ finding_status: "issue_found", problem_summary: "Synthetic issue",
    evidence: ["index.html:1: synthetic"], unified_diff: "synthetic patch" });
  assert.equal(classifyCoderOutcome(noIssue), "no_issue");
  assert.equal(classifyCoderOutcome(patch), "patch_prepared");
  assert.equal(classifyCoderOutcome(buildAgentReport({ finding_status: "issue_found" })), "needs_research");
  assert.equal(classifyCoderOutcome(buildAgentReport({ finding_status: "blocked" })), "blocked");
  assert.equal(classifyCoderOutcome({ ...noIssue, patch_available: true }), "invalid");
  assert.equal(classifyCoderOutcome({ ...patch, verification_status: "passed" }), "invalid");
  assert.equal(classifyCoderOutcome({ finding_status: "private text" }), "invalid");
  assert.equal(classifyCoderOutcome(null), "invalid");
});

test("legal reporting requires one successful fixed advisory marker", () => {
  const run = (steps) => ({ jobs: [{ name: "Локальная модель готовит исправление", steps }] });
  const pending = { name: "Юрист / advisory_review_pending", conclusion: "success" };
  const clean = { name: "Юрист / no_trigger_detected_not_legal_approval", conclusion: "success" };
  const metrics = summarizeQwenRuns([run([pending]), run([clean]), run([pending, clean]),
    run([{ ...pending, conclusion: "failure" }])]);
  assert.equal(metrics.legal_pending, 1);
  assert.equal(metrics.legal_no_trigger, 1);
  const coverage = summarizeStaffCoverage({ qwenMetrics: metrics });
  assert.equal(coverage.find(x => x.key === "legal").status, "evidence_found");
  assert.match(coverage.find(x => x.key === "legal").detail, /источники права не проверены/);
});

test("skipped model setup is not evidence of an empty queue", () => {
  const run = (steps, conclusion = "failure") => ({ jobs: [
    { name: "Локальная модель готовит исправление", conclusion, steps }
  ] });
  const skipped = { name: "Скачать бесплатную модель с лицензией Apache 2.0", conclusion: "skipped" };
  const marker = { name: "Очередь Qwen / no_task", conclusion: "success" };
  const metrics = summarizeQwenRuns([
    run([{ name: "Проверить настройки затрат до сборки модели", conclusion: "success" }, skipped]),
    run([marker, skipped], "success"),
    run([{ ...marker, conclusion: "failure" }, skipped], "timed_out"),
    run([marker, { name: "Запустить локальную модель и подготовить patch", conclusion: "success" }], "success"),
  ]);
  assert.equal(metrics.no_task, 1);
  assert.equal(metrics.model_not_run, 2);
  assert.equal(metrics.failed, 2);
  assert.equal(metrics.model_unknown, 1);
});

test("missing required GitHub evidence yields an explicit incomplete report", async () => {
  const { collectRequiredEvidence, incompleteReport } = await import("../../scripts/fam-agent-governance.mjs");
  const unavailable = await collectRequiredEvidence(async () => { throw new Error("private diagnostic"); }, "test");
  assert.equal(unavailable, null);
  const report = incompleteReport(Date.parse("2026-12-17T04:00:00Z"));
  assert.match(report, /не подтверждено/);
  assert.match(report, /постановка и запуск заданий.*остановлены/);
  assert.doesNotMatch(report, /private diagnostic/);
  const malformed = await collectRequiredEvidence(async path => path.startsWith("/pulls") ? [] : {}, "test");
  assert.equal(malformed, null);
});

test("one unavailable PR file list does not erase the remaining evidence", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  const evidence = await collectRequiredEvidence(async path => {
    if (path.startsWith("/pulls?")) return [{ number: 12 }, { number: 13 }];
    if (path.includes("/12/files")) throw new Error("unavailable");
    if (path.includes("/13/files")) return [{ filename: "docs/example.md" }];
    return { workflow_runs: [] };
  }, "test");
  assert.equal(evidence.pulls[0].files, null);
  assert.deepEqual(evidence.pulls[1].files, ["docs/example.md"]);
});

test("Qwen job evidence is bounded and missing data is not counted as success", async () => {
  const { fetchQwenRunDetails } = await import("../../scripts/fam-agent-governance.mjs");
  const calls = [];
  const runs = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, run_attempt: 1 }));
  const result = await fetchQwenRunDetails(runs, "synthetic", async path => {
    calls.push(path);
    if (path.includes("/2/")) throw new Error("unavailable");
    if (path.includes("/3/")) return { total_count: 101, jobs: [] };
    return { total_count: 1, jobs: [{ name: "Локальная модель готовит исправление" }] };
  });
  assert.equal(calls.length, 20);
  assert.equal(result.sampled, 20);
  assert.equal(result.unavailable, 2);
  assert.equal(result.details.length, 18);
  assert.equal(summarizeQwenRuns(result.details).runs, 18);
});

test("Boss completes the report with real-shaped GitHub responses and no network", () => {
  const moduleUrl = new URL("../../scripts/fam-agent-governance.mjs", import.meta.url).href;
  const program = `
    const now = new Date().toISOString();
    let report = "";
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname.replace("/repos/example/project", "");
      let body;
      if (path === "/pulls") body = [];
      else if (path === "/actions/workflows/fam-codex-developer.yml/runs") body = { workflow_runs: [
        { id: 123, run_attempt: 1, created_at: now, status: "completed", conclusion: "success",
          jobs: [] }
      ] };
      else if (path === "/actions/runs/123/attempts/1/jobs") body = { total_count: 1, jobs: [
        { name: "Локальная модель готовит исправление", conclusion: "success",
          started_at: now, completed_at: now, steps: [
            { name: "Очередь Qwen / no_task", conclusion: "success" }
          ] }
      ] };
      else if (path.startsWith("/actions/workflows/")) body = { workflow_runs: [] };
      else if (path === "/issues" && options.method === "POST") {
        report = JSON.parse(options.body).body; body = { number: 1 };
      } else if (path === "/issues") body = [];
      else throw new Error("unexpected mock path " + path);
      return Response.json(body);
    };
    const { main } = await import(${JSON.stringify(moduleUrl)});
    await main();
    if (!report.includes("Qwen за последние запуски: всего 1") ||
        !report.includes("без задачи 1")) throw new Error("report missing real job evidence");
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { PATH: process.env.PATH, GH_TOKEN: "synthetic", GITHUB_REPOSITORY: "example/project",
      GITHUB_REF: "refs/heads/test", GITHUB_EVENT_NAME: "workflow_dispatch" },
    encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("conflict detection includes older PRs beyond the approval sample", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  const prs = Array.from({ length: 125 }, (_, i) => ({ number: i + 1 }));
  let concurrent = 0, peak = 0;
  const evidence = await collectRequiredEvidence(async path => {
    if (path.startsWith("/pulls?")) return path.includes("page=2") ? prs.slice(100) : prs.slice(0, 100);
    const match = /^\/pulls\/(\d+)\/files/.exec(path);
    if (match) {
      concurrent++; peak = Math.max(peak, concurrent);
      await new Promise(resolve => setImmediate(resolve));
      concurrent--;
      const n = Number(match[1]);
      return [{ filename: n === 1 || n === 125 ? "index.html" : "docs/" + n + ".md" }];
    }
    return { workflow_runs: [] };
  }, "synthetic");
  assert.equal(evidence.selected.length, 25);
  assert.equal(evidence.pulls.length, 125);
  assert.equal(evidence.limited, true); // approval checks still cover only 25
  assert.ok(peak <= 8);
  assert.deepEqual(findDisputes(evidence.pulls).map(d => d.prs), [[1, 125]]);
});

test("incomplete or inconsistent PR pages never establish full coverage", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  const first = Array.from({ length: 100 }, (_, i) => ({ number: i + 1 }));
  const duplicate = await collectRequiredEvidence(async path => {
    if (path.startsWith("/pulls?")) return path.includes("page=2") ? [first[0]] : first;
    return {};
  }, "synthetic");
  assert.equal(duplicate, null);
  const capped = await collectRequiredEvidence(async path => {
    if (path.startsWith("/pulls?")) return path.includes("page=2")
      ? first.map(p => ({ number: p.number + 100 })) : first;
    if (path.includes("/files")) return [];
    return { workflow_runs: [] };
  }, "synthetic");
  assert.equal(capped.pulls.length, 200);
  assert.equal(capped.limited, true);
});

test("scheduled Boss report survives an unavailable bridge without dispatching work", () => {
  const moduleUrl = new URL("../../scripts/fam-agent-governance.mjs", import.meta.url).href;
  const program = `
    let report = "", dispatches = 0, bridgeCalls = 0;
    globalThis.fetch = async (url, options = {}) => {
      const parsed = new URL(url);
      if (parsed.hostname === "bridge.invalid") {
        bridgeCalls++;
        return Response.json({ error_code: "unavailable" }, { status: 503 });
      }
      if (parsed.hostname !== "api.github.com") throw new Error("unexpected external request");
      const path = parsed.pathname.replace("/repos/example/project", "");
      if (path.includes("/dispatches")) { dispatches++; throw new Error("unexpected dispatch"); }
      if (path === "/pulls") return Response.json([]);
      if (path.startsWith("/actions/workflows/")) return Response.json({ workflow_runs: [] });
      if (path === "/issues" && options.method === "POST") {
        report = JSON.parse(options.body).body;
        return Response.json({ number: 1 });
      }
      if (path === "/issues") return Response.json([]);
      throw new Error("unexpected GitHub path");
    };
    const { main } = await import(${JSON.stringify(moduleUrl)});
    await main();
    if (!bridgeCalls || dispatches || !report.includes("Архив наблюдений недоступен") ||
        !report.includes("проверка очереди") && !report.includes("Связь Supabase → GitHub недоступна")) {
      throw new Error("scheduled failure was not reported safely");
    }
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { PATH: process.env.PATH, GH_TOKEN: "synthetic", GITHUB_REPOSITORY: "example/project",
      GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "schedule", GITHUB_RUN_ID: "123",
      FAM_AGENT_BRIDGE_URL: "https://bridge.invalid", FAM_AGENT_WORKER_TOKEN: "synthetic-token-only",
      FAM_QWEN_AUTONOMY_APPROVED: "true" },
    encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("scheduled Boss dispatches one reserved owner task and reports validated aggregates", () => {
  const moduleUrl = new URL("../../scripts/fam-agent-governance.mjs", import.meta.url).href;
  const program = `
    let report = "", dispatches = 0;
    const actions = [];
    globalThis.fetch = async (url, options = {}) => {
      const parsed = new URL(url);
      if (parsed.hostname === "bridge.invalid") {
        const { action } = JSON.parse(options.body); actions.push(action);
        const responses = {
          owner_pr_observations: { rows: [] },
          staff_handoff_evidence: { rows: ["orchestrator","safety","legal","growth"].map(role_key => ({ role_key, observed: null })) },
          staff_deadlines: { rows: [] },
          worker_execution_health: { health: { state: "healthy", consecutive_failures: 0, recent_failure: false } },
          technical_health: { health: { state: "healthy", consecutive_issues: 0, reasons: [] } },
          health: { queue: { queued: 0, claimed: 0, in_progress: 0, failed_last_24h: 0, expired_leases: 0, oldest_queued_minutes: 0 } },
          metrics: { metrics: [] },
          moderation_metrics: { summary: { generated_at: "2026-12-17T04:00:00Z", total_bucket: "none", categories: [] } },
          development_advisor_metrics: { snapshots: [] },
          legal_publication_dates: { dates: [] },
          reserve_owner_dispatch: { reserved: true },
          reserve_inspector_dispatch: { reserved: false },
        };
        if (!Object.hasOwn(responses, action)) throw new Error("unexpected bridge action");
        return Response.json({ ok: true, ...responses[action] });
      }
      if (["publication.pravo.gov.ru","www.publication.pravo.gov.ru"].includes(parsed.hostname))
        return Response.json({}, { status: 503 });
      if (parsed.hostname !== "api.github.com") throw new Error("unexpected external request");
      const path = parsed.pathname.replace("/repos/example/project", "");
      if (path === "/pulls") return Response.json([]);
      if (path === "/actions/workflows/fam-codex-developer.yml/dispatches") {
        if (options.method !== "POST" || JSON.parse(options.body).ref !== "main") throw new Error("bad dispatch");
        dispatches++; return new Response(null, { status: 204 });
      }
      if (path.startsWith("/actions/workflows/")) return Response.json({ workflow_runs: [] });
      if (path === "/issues" && options.method === "POST") {
        report = JSON.parse(options.body).body; return Response.json({ number: 1 });
      }
      if (path === "/issues") return Response.json([]);
      throw new Error("unexpected GitHub path");
    };
    const { main } = await import(${JSON.stringify(moduleUrl)});
    await main();
    if (dispatches !== 1 || actions.filter(a => a === "reserve_owner_dispatch").length !== 1 ||
        !report.includes("Qwen запущен по ограниченной резервации") ||
        !report.includes("последняя проверка успешна") || !report.includes("Связь подтверждена"))
      throw new Error("scheduled report or bounded dispatch missing");
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
    env: { PATH: process.env.PATH, GH_TOKEN: "synthetic", GITHUB_REPOSITORY: "example/project",
      GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "schedule", GITHUB_RUN_ID: "123",
      FAM_AGENT_BRIDGE_URL: "https://bridge.invalid", FAM_AGENT_WORKER_TOKEN: "synthetic-token-only",
      FAM_QWEN_AUTONOMY_APPROVED: "true" },
    encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test("queue completions do not imply verified fixes", () => {
  const report = makeReport({ now: NOW, agentMetrics: [
    { agent: "technical", total: 954, completed: 947, failed: 7, active: 0 },
  ] });
  assert.match(report, /завершено задач 947/);
  assert.match(report, /Завершение задачи не подтверждает исправление/);
  assert.doesNotMatch(report, /technical: всего 954, успешно 947/);
});


test("developer coverage distinguishes an empty queue, setup failure and a model step", () => {
  const run = steps => ({ jobs: [{ name: "Локальная модель готовит исправление", conclusion: "success", steps }] });
  const empty = { name: "Очередь Qwen / no_task", conclusion: "success" };
  const model = { name: "Запустить локальную модель и подготовить patch", conclusion: "success" };
  const role = runs => summarizeStaffCoverage({ qwenMetrics: summarizeQwenRuns(runs) }).find(row => row.key === "qwen");
  assert.equal(role([run([empty])]).status, "checked_no_signal");
  assert.equal(role([run([])]).status, "partial");
  assert.equal(role([run([model])]).status, "evidence_found");
  assert.match(role([run([model])]).detail, /шаги модели: 1/);
});

test("large PRs retain complete file evidence only on a stable head", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  const sha = "a".repeat(40);
  async function collect(changed) {
    return collectRequiredEvidence(async path => {
      if (path.startsWith("/pulls?")) return [{number: 335, head: {sha}}, {number: 276}];
      if (path === "/pulls/335") return {head: {sha: changed ? "b".repeat(40) : sha}};
      if (path.startsWith("/pulls/335/files")) {
        const page = path.includes("page=3") ? 3 : path.includes("page=2") ? 2 : 1;
        return Array.from({length: page === 3 ? 52 : 100}, (_, i) => ({
          filename: page === 3 && i === 51 ? "scripts/shared.mjs" : "src/" + page + "-" + i
        }));
      }
      if (path.startsWith("/pulls/276/files")) return [{filename: "scripts/shared.mjs"}];
      return {workflow_runs: []};
    }, "synthetic");
  }
  const stable = await collect(false);
  assert.equal(stable.pulls[0].files.length, 252);
  assert.deepEqual(findDisputes(stable.pulls).map(d => d.prs), [[276,335]]);
  const moved = await collect(true);
  assert.equal(moved.pulls[0].files, null);
  assert.equal(moved.limited, true);
});

test("duplicate files and API ceiling leave large PR evidence unknown", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  for (const duplicate of [true, false]) {
    const evidence = await collectRequiredEvidence(async path => {
      if (path.startsWith("/pulls?")) return [{number: 1, head: {sha: "a".repeat(40)}}];
      if (path.startsWith("/pulls/1/files")) {
        const page = Number(/&page=(\d+)/.exec(path)?.[1] || 1);
        return Array.from({length: 100}, (_, i) => ({filename: "src/" + (duplicate ? 0 : page) + "-" + i}));
      }
      return {workflow_runs: []};
    }, "synthetic");
    assert.equal(evidence.pulls[0].files, null);
    assert.equal(evidence.limited, true);
  }
});

test("large PR pagination has a shared request budget and preserves unknown coverage", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  const sha = "a".repeat(40);
  const prs = Array.from({length: 40}, (_, i) => ({number: i + 1, head: {sha}}));
  let extra = 0;
  const evidence = await collectRequiredEvidence(async path => {
    if (path.startsWith("/pulls?")) return prs;
    if (/^\/pulls\/\d+$/.test(path)) { extra++; return {head: {sha}}; }
    const match = /^\/pulls\/\d+\/files\?per_page=100(?:&page=(\d+))?$/.exec(path);
    if (match) {
      const page = Number(match[1] || 1);
      if (page > 1) extra++;
      return Array.from({length: page <= 2 ? 100 : 1}, (_, i) => ({filename: "src/" + page + "-" + i}));
    }
    return {workflow_runs: []};
  }, "synthetic");
  assert.equal(extra, 100);
  assert.ok(evidence.pulls.some(pr => pr.files === null));
  assert.ok(evidence.pulls.some(pr => pr.files?.length === 201));
  assert.equal(evidence.limited, true);
});

test("report identifies PRs whose file lists could not be verified", () => {
  const report = makeReport({limited: true, unreviewedPulls: [335, 276, 335, "<script>", -1]});
  assert.match(report, /Списки файлов не подтверждены у PR: #276, #335/);
  assert.match(report, /Пересечения с ними не проверены/);
  assert.doesNotMatch(report, /<script>/);
  assert.doesNotMatch(makeReport({unreviewedPulls: []}), /Списки файлов не подтверждены/);
});

test("Integrator never confirms approval or CI from missing identity, revision or incomplete checks", () => {
  const sha = "a".repeat(40);
  const rows = summarizePullRequestGovernance({
    pulls: [
      { number: 91, draft: false, head: { sha } },
      { number: 92, draft: false, user: { login: "contributor" } },
      { number: 93, draft: false, user: { login: "contributor" }, head: { sha } },
    ],
    checksByPull: { "93": { runs: [], incomplete: true } },
    statusesByPull: { "93": { state: "success", total_count: 1 } },
    reviewsByPull: { "92": { items: [{ user: { login: "owner" }, state: "APPROVED" }] } },
    ownerCommentsByPull: { "91": { items: [{
      body: "FAM-OWNER-APPROVED " + sha, created_at: "2026-12-01T00:00:00Z",
    }] } },
    ownerLogin: "owner",
  });
  assert.equal(rows[0].owner_review, "unknown");
  assert.equal(rows[1].owner_review, "unknown");
  assert.equal(rows[2].ci_status, "unknown");

  const unconfigured = summarizePullRequestGovernance({
    pulls: [{ number: 94, draft: false, head: { sha } }],
    ownerCommentsByPull: { "94": { items: [{
      body: "FAM-OWNER-APPROVED " + sha, created_at: "2026-12-01T00:00:00Z",
    }] } },
  });
  assert.equal(unconfigured[0].owner_review, "unknown");
});

test("rename conflicts include the old path without changing canonical PR files", async () => {
  const { collectRequiredEvidence } = await import("../../scripts/fam-agent-governance.mjs");
  const collect = previous => collectRequiredEvidence(async path => {
    if (path.startsWith("/pulls?")) return [{number: 1}, {number: 2}];
    if (path.startsWith("/pulls/1/files")) return [{
      filename: "scripts/new.mjs", status: "renamed", previous_filename: previous,
    }];
    if (path.startsWith("/pulls/2/files")) return [{filename: "scripts/old.mjs", status: "modified"}];
    return {workflow_runs: []};
  }, "synthetic");
  const evidence = await collect("scripts/old.mjs");
  assert.deepEqual(evidence.pulls[0].files, ["scripts/new.mjs"]);
  assert.deepEqual(findDisputes(evidence.pulls), [{
    prs: [1, 2], files: ["scripts/old.mjs"], highRisk: true,
  }]);
  const incomplete = await collect(undefined);
  assert.equal(incomplete.pulls[0].files, null);
  assert.equal(incomplete.limited, true);
});

test("Qwen evidence is pinned to the observed attempt", async () => {
  const { fetchQwenRunDetails } = await import("../../scripts/fam-agent-governance.mjs");
  const paths = [];
  const evidence = await fetchQwenRunDetails([{ id: 42, run_attempt: 1 }, { id: 43 }],
    "synthetic", async path => {
      paths.push(path);
      return { total_count: 1, jobs: [{ name: "synthetic" }] };
    });
  assert.deepEqual(paths, ["/actions/runs/42/attempts/1/jobs?per_page=100"]);
  assert.equal(evidence.details.length, 1);
  assert.equal(evidence.unavailable, 1);
});
