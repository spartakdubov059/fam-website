import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  REPORT_MARKER,
  publishIssue,
  areCoderRunsComplete,
  buildCoderRunsPath,
  findDisputes,
  inspectAgents,
  proposeTeamImprovements,
  makeReport,
  summarizeQwenRuns,
  summarizeAgentQueue,
  inspectPostMerge,
  formatMoscowTimestamp,
  shouldPublishGovernanceReport,
  renderLegalScopeStatus,
  renderLegalObservationStatus,
  inspectLegalEvidenceWarnings,
  summarizeLegalStaffSignal,
  renderDevelopmentScopeStatus,
  renderBossBrief,
  classifyPullEvidence,
  buildRecruiterStaffSignal,
  main,
} from "../../scripts/fam-agent-governance.mjs";
import { mapInspectorWarning } from "../../scripts/fam-governance-bridge.mjs";
import {
  ownerApproval,
  exactPostMergeCI,
  exactBranchCI,
  classifyReviewState,
  collectCoderLifecycle,
  lifecycleStagesForRow,
  persistLifecycleRows,
  formatCoderLifecycle,
} from "../../scripts/fam-agent-lifecycle.mjs";

const NOW = Date.parse("2026-11-13T19:00:00Z");
const earlier = (days) => new Date(NOW - days * 86_400_000).toISOString();

test("Qwen telemetry query is bounded to seven days and five free API pages", () => {
  const url = new URL(buildCoderRunsPath(NOW, 2), "https://api.github.com");
  assert.equal(url.pathname, "/actions/workflows/fam-codex-developer.yml/runs");
  assert.equal(url.searchParams.get("branch"), "main");
  assert.equal(url.searchParams.get("created"), ">=" + new Date(NOW - 7 * 86_400_000).toISOString());
  assert.equal(url.searchParams.get("per_page"), "100");
  assert.equal(url.searchParams.get("page"), "2");
  assert.throws(() => buildCoderRunsPath(NOW, 6), /bounded coder telemetry/);
});

test("Qwen source completeness supports bounded recent windows and fails closed on missing pages or jobs", () => {
  const listedRuns = Array.from({ length: 40 }, (_, index) => ({ id: index + 1 }));
  const detailedRuns = Array.from({ length: 20 }, () => ({ jobs_complete: true }));
  assert.equal(areCoderRunsComplete({
    totalCount: 40, listedRuns, detailedRuns, pagesComplete: true,
  }), true);
  assert.equal(areCoderRunsComplete({
    totalCount: 140, listedRuns: listedRuns.slice(0, 20), detailedRuns, pagesComplete: true,
  }), false);
  assert.equal(areCoderRunsComplete({
    totalCount: 40, listedRuns, detailedRuns, pagesComplete: false,
  }), false);
  assert.equal(areCoderRunsComplete({
    totalCount: 40, listedRuns, detailedRuns: detailedRuns.map((run, index) =>
      index === 3 ? { jobs_complete: false } : run), pagesComplete: true,
  }), false);
  assert.equal(areCoderRunsComplete({
    totalCount: 2, listedRuns: [{ id: 1 }, { id: 1 }],
    detailedRuns: [{ jobs_complete: true }, { jobs_complete: true }], pagesComplete: true,
  }), false);
});

test("Qwen QA metrics distinguish a failed QA job from an unconfirmed QA job", () => {
  const run = (qaConclusion) => ({
    conclusion: "success",
    jobs: [
      { name: "Локальная модель готовит исправление", status: "completed", conclusion: "success",
        started_at: earlier(0), completed_at: earlier(0),
        steps: [{ name: "Запустить локальную модель и подготовить patch", conclusion: "success" }] },
      { name: "Независимая проверка без модели и секретов", status: qaConclusion === "in_progress" ? "in_progress" : "completed", conclusion: qaConclusion },
    ],
  });
  const failed = summarizeQwenRuns([run("failure")]);
  assert.equal(failed.model_generated, 1);
  assert.equal(failed.qa_passed, 0);
  assert.equal(failed.qa_failed, 1);
  assert.equal(failed.qa_unconfirmed, 0);

  const pending = summarizeQwenRuns([run("in_progress")]);
  assert.equal(pending.model_generated, 1);
  assert.equal(pending.model_result_unconfirmed, 1);
  assert.equal(pending.model_no_patch, 0);
  assert.equal(pending.qa_passed, 0);
  assert.equal(pending.qa_failed, 0);
  assert.equal(pending.qa_unconfirmed, 1);

  const noPatch = summarizeQwenRuns([run("skipped")]);
  assert.equal(noPatch.model_no_patch, 1);
  assert.equal(noPatch.model_result_unconfirmed, 0);
  assert.equal(noPatch.model_generated, 0);

  const missingQa = run("success");
  missingQa.jobs.pop();
  const missing = summarizeQwenRuns([missingQa]);
  assert.equal(missing.model_no_patch, 0);
  assert.equal(missing.model_result_unconfirmed, 1);
  assert.equal(missing.model_generated, 0);

  const passed = summarizeQwenRuns([run("success")]);
  assert.equal(passed.qa_passed, 1);
  assert.equal(passed.qa_failed, 0);
  assert.equal(passed.qa_unconfirmed, 0);
});

test("ARBITER and INTEGRATOR report no signal for empty evidence and no data for incomplete evidence", () => {
  assert.deepEqual(classifyPullEvidence({ complete: true, disputes: [], pulls: [] }), {
    arbiter: { state: "checked_no_signal", evidence_count: 0, detail: "в полной выборке PR пересечений файлов не обнаружено" },
    integrator: { state: "checked_no_signal", evidence_count: 0, detail: "полная выборка не содержит открытых PR для плана внедрения" },
  });
  const confirmed = classifyPullEvidence({
    complete: true,
    disputes: [{ number: 2 }],
    pulls: [{ number: 1 }],
  });
  assert.equal(confirmed.arbiter.state, "confirmed");
  assert.equal(confirmed.arbiter.evidence_count, 1);
  assert.equal(confirmed.integrator.state, "confirmed");
  assert.equal(confirmed.integrator.evidence_count, 1);
  assert.equal(classifyPullEvidence({ complete: false, disputes: [{ number: 2 }], pulls: [{ number: 1 }] }).arbiter.state, "no_data");
  assert.equal(classifyPullEvidence({ complete: false, disputes: [{ number: 2 }], pulls: [{ number: 1 }] }).integrator.state, "no_data");
});

test("daily Boss report is scheduled for 07:00 Moscow time", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  assert.ok(workflow.indexOf("schedule:") < workflow.indexOf('cron: "0 4 * * *"'));
  assert.match(workflow, /# 04:00 UTC = 07:00 Europe\/Moscow\./);
  assert.match(workflow, /schedule:[\s\S]*?cron: "0 4 \* \* \*"/);
});

test("scheduled report main path includes all nine staff roles and only uses intercepted GitHub calls", async () => {
  const envKeys = [
    "GH_TOKEN", "GITHUB_REPOSITORY", "GITHUB_EVENT_NAME", "FAM_AGENT_BRIDGE_URL",
    "FAM_AGENT_WORKER_TOKEN", "FAM_AGENT_INTEGRATOR_TOKEN", "FAM_INSPECTOR_SYNTHETIC_SIGNAL",
  ];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const previousFetch = globalThis.fetch;
  const requests = [];
  let createdIssue;
  process.env.GH_TOKEN = "synthetic-test-token";
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  process.env.GITHUB_EVENT_NAME = "schedule";
  for (const key of envKeys.slice(3)) delete process.env[key];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    requests.push({ path: url.pathname + url.search, method: options.method || "GET" });
    if (url.pathname.endsWith("/pulls")) return Response.json([]);
    if (url.pathname.endsWith("/actions/workflows/fam-codex-developer.yml/runs")) {
      return Response.json({ total_count: 0, workflow_runs: [] });
    }
    if (url.pathname.endsWith("/actions/workflows/fam-domain-sync.yml/runs") ||
        url.pathname.endsWith("/actions/workflows/fam-netlify-production.yml/runs")) {
      return Response.json({ workflow_runs: [] });
    }
    if (url.pathname.endsWith("/issues") && (options.method || "GET") === "GET") return Response.json([]);
    if (url.pathname.endsWith("/issues") && options.method === "POST") {
      createdIssue = JSON.parse(options.body);
      return Response.json({ number: 987654 });
    }
    throw new Error("Unexpected intercepted request: " + url.pathname);
  };
  try {
    await main();
  } finally {
    globalThis.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(requests.filter((request) => request.method === "POST").length, 1);
  assert.ok(createdIssue?.body?.includes(REPORT_MARKER));
  for (const role of [
    "Босс (ARBITER)", "Проверяющий (INSPECTOR)", "Юрист (LEGAL)", "Разработчик (Qwen)",
    "Испытатель (QA)", "Связной (INTEGRATOR)", "Советник (RECRUITER)",
    "Надзиратель (MODERATOR)", "Советник по развитию",
  ]) assert.ok(createdIssue.body.includes(role), "missing role in report: " + role);
  assert.match(createdIssue.body, /FAM_CURRENT:[^\n]*не оценено/);
  assert.match(createdIssue.body, /FAM_RU:[^\n]*не оценено/);
  assert.doesNotMatch(createdIssue.body, /synthetic-test-token|student@example\.com/);
});

test("scheduled report updates its existing open issue instead of creating a duplicate", async () => {
  const envKeys = [
    "GH_TOKEN", "GITHUB_REPOSITORY", "GITHUB_EVENT_NAME", "FAM_AGENT_BRIDGE_URL",
    "FAM_AGENT_WORKER_TOKEN", "FAM_AGENT_INTEGRATOR_TOKEN", "FAM_INSPECTOR_SYNTHETIC_SIGNAL",
  ];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const previousFetch = globalThis.fetch;
  const requests = [];
  let updatedIssue;
  process.env.GH_TOKEN = "synthetic-test-token";
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  process.env.GITHUB_EVENT_NAME = "schedule";
  for (const key of envKeys.slice(3)) delete process.env[key];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    requests.push({ path: url.pathname + url.search, method: options.method || "GET" });
    if (url.pathname.endsWith("/pulls")) return Response.json([]);
    if (url.pathname.endsWith("/actions/workflows/fam-codex-developer.yml/runs")) {
      return Response.json({ total_count: 0, workflow_runs: [] });
    }
    if (url.pathname.endsWith("/actions/workflows/fam-domain-sync.yml/runs") ||
        url.pathname.endsWith("/actions/workflows/fam-netlify-production.yml/runs")) {
      return Response.json({ workflow_runs: [] });
    }
    if (url.pathname.endsWith("/issues") && (options.method || "GET") === "GET") {
      return Response.json([{
        number: 123,
        title: "FAM: ежедневный доклад штаба агентов",
        user: { login: "spartakdubov059" },
        body: "existing report " + REPORT_MARKER,
      }]);
    }
    if (url.pathname.endsWith("/issues/123") && options.method === "PATCH") {
      updatedIssue = JSON.parse(options.body);
      return Response.json({ number: 123 });
    }
    throw new Error("Unexpected intercepted request: " + url.pathname);
  };
  try {
    await main();
  } finally {
    globalThis.fetch = previousFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(requests.filter((request) => request.method === "POST").length, 0);
  assert.equal(requests.filter((request) => request.method === "PATCH").length, 1);
  assert.ok(updatedIssue?.body?.includes(REPORT_MARKER));
  assert.doesNotMatch(updatedIssue.body, /synthetic-test-token|student@example\.com/);
});

test("single daily governance report is scheduled for 07:00 Moscow time", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  assert.match(workflow, /schedule:\s*\n\s*# 04:00 UTC = 07:00 Europe\/Moscow\.\s*\n\s*- cron: "0 4 \* \* \*"/);
});

test("daily report reuses its issue after paginating past 100 open repository items", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  const calls = [];
  const firstPage = Array.from({ length: 100 }, (_, index) => ({ number: index + 1, pull_request: {}, body: "" }));
  firstPage[0] = {
    number: 1,
    title: "FAM: ежедневный доклад штаба агентов",
    user: { login: "untrusted-contributor" },
    body: REPORT_MARKER + "\\nnot the report issue",
  };
  const reportIssue = {
    number: 900,
    title: "FAM: ежедневный доклад штаба агентов",
    user: { login: "github-actions[bot]" },
    body: REPORT_MARKER + "\\nold report",
  };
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
    assert.deepEqual(JSON.parse(calls[2].options.body), {
      title: "FAM: ежедневный доклад штаба агентов",
      body: "new daily report",
    });
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
});

test("daily report renames and reuses the trusted legacy control-tower issue", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  const calls = [];
  const legacyIssue = {
    number: 82,
    title: "FAM: контроль конфликтов, работоспособности и найма агентов",
    user: { login: "spartakdubov059" },
    body: REPORT_MARKER + "\\nlegacy daily control-tower report",
  };
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/issues?state=open&per_page=100&page=1")) {
      return { ok: true, status: 200, json: async () => [legacyIssue] };
    }
    if (url.endsWith("/issues/82") && options.method === "PATCH") {
      return { ok: true, status: 200, json: async () => ({ number: 82 }) };
    }
    throw new Error("Trusted legacy report should be updated rather than duplicated");
  };
  try {
    const result = await publishIssue("new daily report", "test-token", fakeFetch);
    assert.equal(result, "Обновлена задача #82");
    assert.equal(calls.filter((call) => call.options.method === "PATCH").length, 1);
    assert.equal(calls.filter((call) => call.options.method === "POST").length, 0);
    assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
      title: "FAM: ежедневный доклад штаба агентов",
      body: "new daily report",
    });
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
});

test("daily report never updates a matching marker issue created by an untrusted author", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  const calls = [];
  const attackerIssue = {
    number: 77,
    title: "FAM: ежедневный доклад штаба агентов",
    user: { login: "untrusted-contributor" },
    body: REPORT_MARKER + "\\nattacker-controlled issue",
  };
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/issues?state=open&per_page=100&page=1")) {
      return { ok: true, status: 200, json: async () => [attackerIssue] };
    }
    if (url.endsWith("/issues") && options.method === "POST") {
      return { ok: true, status: 201, json: async () => ({ number: 901 }) };
    }
    throw new Error("Untrusted marker issues must never be patched");
  };
  try {
    const result = await publishIssue("new daily report", "test-token", fakeFetch);
    assert.equal(result, "Создана задача #901");
    assert.equal(calls.filter((call) => call.options.method === "PATCH").length, 0);
    assert.equal(calls.filter((call) => call.options.method === "POST").length, 1);
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
});

test("daily report stops safely at the issue scan limit instead of risking a duplicate", async () => {
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "spartakdubov059/fam-website";
  const calls = [];
  const fullPage = Array.from({ length: 100 }, (_, index) => ({ number: index + 1, pull_request: {}, body: "" }));
  const fakeFetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.includes("/issues?state=open&per_page=100&page=")) {
      return { ok: true, status: 200, json: async () => fullPage };
    }
    throw new Error("An incomplete scan must not create or update an issue");
  };
  try {
    await assert.rejects(
      () => publishIssue("new daily report", "test-token", fakeFetch),
      /превысил безопасный предел поиска отчёта/
    );
    assert.equal(calls.length, 10);
    assert.ok(calls.every((call) => call.options.method === undefined));
  } finally {
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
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

test("Qwen workflow accepts the trusted INSPECTOR dispatch actor", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  const generateJob = workflow.split("  generate:")[1]?.split("  verify:")[0] ?? "";
  assert.match(generateJob, /github\.actor == 'spartakdubov059'/);
  assert.match(generateJob, /github\.actor == 'github-actions\[bot\]'/);
  assert.doesNotMatch(generateJob, /github\.event_name == 'workflow_dispatch'/);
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

test("RECRUITER reports only evidence-bound improvements for the approved roles", () => {
  assert.deepEqual(buildRecruiterStaffSignal({ proposals: [], sourcesComplete: false }), {
    state: "no_data",
    evidence_count: 0,
    detail: "проверка улучшений действующей команды неполная; отсутствие предложений не считается отсутствием сигнала",
  });
  assert.equal(buildRecruiterStaffSignal({ proposals: [], sourcesComplete: true }).state, "checked_no_signal");
  const proposal = {
    key: "qwen_qa_failure_review",
    roles: "Разработчик (Qwen) и Испытатель (QA)",
    evidence_count: 3,
    authority_change: false,
    reason: "три ошибки Qwen",
    recommendation: "сверить процесс QA",
  };
  const partial = buildRecruiterStaffSignal({ proposals: [proposal], sourcesComplete: false });
  assert.equal(partial.state, "confirmed");
  assert.equal(partial.evidence_count, 1);
  assert.match(partial.detail, /остальные источники проверены не полностью/);
  assert.equal(buildRecruiterStaffSignal({ proposals: [{}], sourcesComplete: true }).state, "no_data");
  assert.equal(buildRecruiterStaffSignal({
    proposals: [{ ...proposal, key: "integration_specialist", roles: "Новая должность" }],
    sourcesComplete: true,
  }).state, "no_data");
});

test("Boss report does not advertise hiring or extra agent roles", () => {
  const report = makeReport({
    proposals: [{ role: "Координатор интеграции изменений", reason: "stale input", permissions: "read-only" }],
    teamImprovementReview: { sources_complete: true, proposals: [] },
  });
  assert.doesNotMatch(report, /предложения по найму|Координатор интеграции изменений|Диагност локального кодирующего агента|Куратор очереди Pull Request/);
  assert.match(report, /девяти утверждённых ролей/);
});

test("RECRUITER proposes bounded improvements to existing roles only from complete repeated signals", () => {
  const evidence = {
    disputes: [{}, {}, {}],
    warnings: [
      { code: "stale_prs", count: 4 },
      { code: "repeated_failures", count: 3 },
    ],
  };
  const incomplete = proposeTeamImprovements({
    ...evidence, pullEvidenceComplete: false, coderRunsComplete: false,
  });
  assert.deepEqual(incomplete, { sources_complete: false, proposals: [] });

  const reviewed = proposeTeamImprovements({
    ...evidence, pullEvidenceComplete: true, coderRunsComplete: true,
  });
  assert.deepEqual(reviewed.proposals.map((proposal) => proposal.key), [
    "arbiter_integrator_conflict_order", "integrator_stale_pr_follow_up", "qwen_qa_failure_review",
  ]);
  assert.ok(reviewed.proposals.every((proposal) => proposal.authority_change === false));
  assert.match(makeReport({ teamImprovementReview: reviewed }), /Полномочия автоматически не меняются/);
  assert.match(makeReport({ teamImprovementReview: reviewed }), /проверяемое улучшение процесса/);
  assert.match(makeReport({ teamImprovementReview: { sources_complete: true, proposals: [] } }), /полной выборке PR и запусков Qwen/);
  assert.match(makeReport({ teamImprovementReview: { sources_complete: false, proposals: [] } }), /оценка потребности в изменении команды не подтверждена/);
});

test("Report escapes untrusted GitHub metadata and clarifies human authority", () => {
  const report = makeReport({
    now: Date.parse("2026-12-03T04:00:00Z"),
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
  assert.match(report, /Ежедневный доклад на 03\.12\.2026 07:00 МСК\./);
  assert.ok(report.includes("#1 ↔ #2"));
});

test("queue agent_key aggregates are not presented as individual staff productivity", () => {
  const report = makeReport({
    agentMetrics: [{ agent: "technical", total: 5, completed: 4, failed: 1, active: 0 }],
  });
  assert.match(report, /Метрики очереди по группам задач/);
  assert.match(report, /сгруппированы по `agent_key` очереди/);
  assert.match(report, /не индивидуальная производительность девяти сотрудников/);
  assert.match(report, /технические задачи \(`technical`\): всего 5, успешно 4, ошибка 1, активны 0/);
});

test("Boss brief keeps unknown sources explicit and does not report an unverified healthy state", () => {
  const brief = renderBossBrief({ count: 7, limited: true, warnings: [], disputes: [], proposals: [] });
  assert.match(brief, /данные неполные; готовность не подтверждена/);
  assert.match(brief, /Очередь Supabase: не подтверждена/);
  assert.match(brief, /LEGAL: данные не подтверждены; MODERATOR: данные не подтверждены/);
  assert.match(brief, /Повторить обзор после восстановления полной выборки/);
  assert.doesNotMatch(brief, /система работает нормально|всё исправлено/i);
});

test("Boss brief prioritizes high-risk warnings without exposing their free text", () => {
  const brief = renderBossBrief({
    warnings: [{ severity: "high", message: "student@example.test: private detail" }],
    disputes: [{ highRisk: true }],
    proposals: [{}],
  });
  assert.match(brief, /Состояние: требует внимания/);
  assert.match(brief, /высокая важность — 1/);
  assert.match(brief, /защищённых — 1/);
  assert.match(brief, /Разобрать подтверждённые предупреждения высокой важности/);
  assert.doesNotMatch(brief, /student@example\.test|private detail/);
});

test("Boss brief reports queue failures and separates Qwen analysis, QA and PR outcomes", () => {
  const brief = renderBossBrief({
    queueLink: "connected",
    queueHealth: { queued: 1, in_progress: 0, failed_last_24h: 1, expired_leases: 1 },
    legalEvidenceLink: "connected",
    legalEvidenceSummary: [
      { scope: "FAM_CURRENT", latest_status: "source_checked" },
      { scope: "FAM_RU", latest_status: "source_checked" },
    ],
    moderationLink: "connected",
    moderationSummary: { total_bucket: "none" },
    qwenMetrics: { runs: 4, model_no_patch: 2, model_generated: 2, model_result_unconfirmed: 0, qa_passed: 1, qa_failed: 1, qa_unconfirmed: 0, pr_created: 1 },
  });
  assert.match(brief, /Состояние: требует внимания/);
  assert.match(brief, /ошибки за сутки 1, просроченные аренды 1/);
  assert.match(brief, /анализ без patch 2, patch 2, результат не подтверждён 0, QA пройдена 1, задача QA завершилась ошибкой 1, QA не подтверждена 0, PR 1/);
  assert.match(brief, /решения остаются на проверке человека/);
});

test("Boss brief highlights unconfirmed Qwen results and treats a missing metric as unknown", () => {
  const validSources = {
    queueLink: "connected",
    queueHealth: { queued: 0, in_progress: 0, failed_last_24h: 0, expired_leases: 0 },
    legalEvidenceLink: "connected",
    legalEvidenceSummary: [
      { scope: "FAM_CURRENT", latest_status: "source_checked" },
      { scope: "FAM_RU", latest_status: "source_checked" },
    ],
    moderationLink: "connected",
    moderationSummary: { total_bucket: "none" },
  };
  const unconfirmed = renderBossBrief({
    ...validSources,
    qwenMetrics: { runs: 3, model_no_patch: 0, model_generated: 0, model_result_unconfirmed: 2, qa_passed: 0, qa_failed: 0, qa_unconfirmed: 0, pr_created: 0 },
  });
  assert.match(unconfirmed, /Состояние: требует внимания/);
  assert.match(unconfirmed, /результат не подтверждён 2/);
  assert.match(unconfirmed, /Разобрать запуски Qwen, для которых этапы результата не подтверждены/);

  const missingMetric = renderBossBrief({
    ...validSources,
    qwenMetrics: { runs: 3, model_no_patch: 1, model_generated: 2, qa_passed: 1, pr_created: 1 },
  });
  assert.match(missingMetric, /данные неполные; готовность не подтверждена/);
  assert.match(missingMetric, /результат не подтверждён метрика отсутствует/);
  assert.match(missingMetric, /задача QA завершилась ошибкой метрика отсутствует/);
});

test("Boss brief treats a detected legal-source change as pending human review", () => {
  const brief = renderBossBrief({
    queueLink: "connected",
    queueHealth: { queued: 0, in_progress: 0, failed_last_24h: 0, expired_leases: 0 },
    legalEvidenceLink: "connected",
    legalEvidenceSummary: [
      { scope: "FAM_CURRENT", latest_status: "change_detected" },
      { scope: "FAM_RU", latest_status: "source_checked" },
    ],
    moderationLink: "connected",
    moderationSummary: { total_bucket: "none" },
    qwenMetrics: { runs: 0, model_no_patch: 0, model_generated: 0, qa_passed: 0, pr_created: 0 },
  });
  assert.match(brief, /Состояние: требует внимания/);
  assert.match(brief, /LEGAL: обнаружено изменение; требуется проверка человека/);
});

test("Boss report uses Moscow time and updates even when the scheduled day has no warnings", () => {
  assert.equal(formatMoscowTimestamp("2026-11-27T04:00:00Z"), "27.11.2026 07:00 МСК");
  assert.equal(shouldPublishGovernanceReport({ eventName: "schedule" }), true);
  assert.equal(shouldPublishGovernanceReport({ eventName: "workflow_dispatch" }), false);
  assert.equal(shouldPublishGovernanceReport({ eventName: "workflow_dispatch", warnings: [{ code: "issue" }] }), true);
  const workflow = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  assert.match(workflow, /schedule:[\s\S]*?cron: "0 4 \* \* \*"/);
  assert.match(makeReport({ now: Date.parse("2026-11-27T04:00:00Z") }), /Ежедневный доклад на 27\.11\.2026 07:00 МСК/);
});

test("Boss report shows separate unassessed LEGAL scopes and never implies release approval", () => {
  const report = makeReport({ now: NOW });
  assert.match(report, /LEGAL — раздельные статусы FAM/);
  assert.match(report, /FAM_CURRENT:[^\n]*не оценено/);
  assert.match(report, /FAM_RU:[^\n]*не оценено/);
  assert.match(report, /статус одного контура не переносится на другой/i);
  assert.match(report, /не являются юридическим заключением или разрешением на выпуск/);
  const unknown = renderLegalScopeStatus({ FAM_CURRENT: "owner_approved", FAM_RU: "merged" });
  assert.match(unknown, /FAM_CURRENT:[^\n]*не оценено/);
  assert.match(unknown, /FAM_RU:[^\n]*не оценено/);
});

test("LEGAL staff metric counts only archive observations and never labels them as legal approval", () => {
  const rows = [
    { scope: "FAM_CURRENT", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "source_checked", observations_30d: 3 },
    { scope: "FAM_RU", latest_checked_at: null, latest_status: "not_assessed", observations_30d: 0 },
  ];
  const signal = summarizeLegalStaffSignal(rows, "connected");
  assert.equal(signal.state, "confirmed");
  assert.equal(signal.evidence_count, 3);
  assert.match(signal.detail, /технических проверок публичных источников/);
  assert.match(signal.detail, /решения остаются на проверке человека/);
  assert.equal(summarizeLegalStaffSignal(rows, "unavailable").state, "no_data");
  assert.equal(summarizeLegalStaffSignal([
    rows[0], { ...rows[1], scope: "FAM_CURRENT" },
  ], "connected").state, "no_data");
  assert.equal(summarizeLegalStaffSignal([
    { ...rows[0], observations_30d: 0 }, rows[1],
  ], "connected").state, "no_data");
  assert.match(renderLegalObservationStatus([
    rows[0], { ...rows[1], observations_30d: "<unsafe>" },
  ], "connected"), /неожиданные поля или статусы; результат неизвестен/);
  assert.doesNotMatch(makeReport({ legalEvidenceSummary: rows, legalEvidenceLink: "connected" }), /Юрист \(LEGAL\).*решение о выпуске принято/);
});

test("INSPECTOR reports unavailable LEGAL sources but never auto-enqueues Qwen work", () => {
  const warnings = inspectLegalEvidenceWarnings([
    { scope: "FAM_CURRENT", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "source_checked", observations_30d: 1 },
    { scope: "FAM_RU", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "source_unavailable", observations_30d: 1 },
  ]);
  assert.deepEqual(warnings, [{
    code: "legal_source_unavailable",
    severity: "medium",
    count: 1,
    message: "LEGAL: официальный источник недоступен для FAM_RU; правовая готовность не подтверждена",
  }]);
  assert.equal(mapInspectorWarning(warnings[0]), null, "source outages are not coder tasks");
  assert.deepEqual(inspectLegalEvidenceWarnings([
    { scope: "FAM_CURRENT", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "source_checked", observations_30d: 1 },
    { scope: "FAM_RU", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "change_detected", observations_30d: 1 },
  ]), []);
  assert.deepEqual(inspectLegalEvidenceWarnings([
    { scope: "FAM_CURRENT", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "source_unavailable", observations_30d: "unsafe" },
    { scope: "FAM_RU", latest_checked_at: "2026-11-27T04:00:00Z", latest_status: "source_checked", observations_30d: 1 },
  ]), []);
});

test("Development Advisor report distinguishes current-site aggregates from unassessed FAM RU", () => {
  const report = makeReport({ now: NOW, developmentScopes: { FAM_CURRENT: "checked_no_signal", FAM_RU: "no_data" } });
  assert.match(report, /Советник по развитию — охват версий/);
  assert.match(report, /FAM_CURRENT:[^\n]*агрегаты проверены/);
  assert.match(report, /FAM_RU:[^\n]*не оценено/);
  assert.match(report, /Предложения относятся только к указанному контуру/);
  const unknown = renderDevelopmentScopeStatus({ FAM_CURRENT: "merged", FAM_RU: "approved" });
  assert.match(unknown, /FAM_CURRENT:[^\n]*не оценено/);
  assert.match(unknown, /FAM_RU:[^\n]*не оценено/);
});

test("Development Advisor reports partial evidence instead of claiming no signal", () => {
  const report = makeReport({
    developmentAdvisor: { state: "partial_data", snapshot_count: 6, proposals: [], idea_data_state: "partial" },
    developmentScopes: { FAM_CURRENT: "partial_data", FAM_RU: "no_data" },
  });
  assert.match(report, /часть агрегированных данных недоступна или скрыта/);
  assert.match(report, /гипотеза по этому направлению не подтверждается/);
  assert.match(report, /часть агрегатов отсутствует или скрыта; вывод неполный/);
});

test("daily Boss report lists all nine approved roles and marks missing measurements honestly", () => {
  const connected = makeReport({ queueLink: "connected", agentMetrics: summarizeAgentQueue([
    { agent_key: "orchestrator", status: "completed", count: 2 },
    { agent_key: "database", status: "failed", count: 1 },
  ]) });
  for (const role of ["Босс", "Проверяющий (INSPECTOR)", "Юрист", "Разработчик (Qwen)",
    "Испытатель (QA)", "Связной (INTEGRATOR)", "Советник (RECRUITER)", "Надзиратель (MODERATOR)", "Советник по развитию"]) {
    assert.ok(connected.includes(role), `missing role ${role}`);
  }
  assert.match(connected, /\*\*Босс \(ARBITER\)\*\* — нет подтверждённых данных/);
  assert.doesNotMatch(connected, /Босс[^\n]*очередь: всего 2/);
  assert.match(connected, /\*\*Юрист \(LEGAL\)\*\* — нет подтверждённых данных/);
  assert.match(connected, /база данных \(`database`\): всего 1, успешно 0, ошибка 1/);

  const unavailable = makeReport({ queueLink: "unavailable" });
  assert.match(unavailable, /\*\*Босс \(ARBITER\)\*\* — нет подтверждённых данных/);
  assert.match(unavailable, /Нулевые показатели не подставляются при недоступном источнике/);
  assert.doesNotMatch(unavailable, /Босс[^\n]*очередь: всего/);
});

test("INSPECTOR flags failed post-merge workflows without triggering rollback", () => {
  const warnings = inspectPostMerge({ runs: [{ conclusion: "failure", event: "push", created_at: earlier(1) }], now: NOW });
  assert.equal(warnings[0].code, "postmerge_workflow_failure");
  assert.deepEqual(inspectPostMerge({ runs: [{ conclusion: "success", event: "push", created_at: earlier(1) }], now: NOW }), []);
  assert.equal(typeof summarizeQwenRuns, "function");
  assert.equal(typeof summarizeAgentQueue, "function");
});

test("Lifecycle approval and CI require exact commits and owner evidence", () => {
  const head = "a".repeat(40);
  const mergeSha = "b".repeat(40);
  const review = {
    id: 1, user: { login: "spartakdubov059" }, state: "APPROVED",
    submitted_at: "2026-11-26T10:00:00Z", commit_id: head,
  };
  assert.equal(ownerApproval([review], "spartakdubov059", head,
    "2026-11-26T11:00:00Z", "2026-11-26T09:00:00Z"), true);
  assert.equal(ownerApproval([review], "spartakdubov059", head,
    null, "2026-11-26T09:00:00Z", "2026-11-26T10:30:00Z"), false);
  assert.equal(ownerApproval([{
    ...review, submitted_at: "2026-11-26T10:40:00Z",
  }], "spartakdubov059", head, null,
  "2026-11-26T09:00:00Z", "2026-11-26T10:30:00Z"), true);
  assert.equal(ownerApproval([{ ...review, commit_id: mergeSha }],
    "spartakdubov059", head, "2026-11-26T11:00:00Z",
    "2026-11-26T09:00:00Z"), false);
  assert.equal(exactPostMergeCI([{
    id: 1, head_sha: mergeSha, head_branch: "main", event: "push",
    created_at: "2026-11-26T11:10:00Z", updated_at: "2026-11-26T11:20:00Z",
    status: "completed", conclusion: "success",
  }], mergeSha, "2026-11-26T11:00:00Z"), "verified");
  assert.equal(exactBranchCI([{
    id: 2, head_sha: head, head_branch: "codex/fam-run-123",
    event: "workflow_dispatch", created_at: "2026-11-26T10:10:00Z",
    updated_at: "2026-11-26T10:20:00Z",
    status: "completed", conclusion: "success",
  }], head, 123, "2026-11-26T10:00:00Z"), "verified");
  assert.equal(classifyReviewState({
    pr_created: true, pr_state: "closed_unmerged", merged: false,
  }), "closed_unmerged");
  assert.equal(classifyReviewState({
    pr_created: true, pr_state: "merged", merged: true, draft: false,
    owner_approved: false, branch_ci: "verified", postmerge: "verified",
  }), "merged_evidence_incomplete");
});

test("Lifecycle requires complete reopen history and ignores stale owner approvals", async () => {
  const head = "a".repeat(40);
  const openedAt = "2026-11-26T09:00:00Z";
  const reopenedAt = "2026-11-26T10:30:00Z";
  const baseRun = {
    id: 123,
    created_at: "2026-11-26T08:00:00Z",
    head_branch: "main",
    jobs: [
      { name: "Локальная модель готовит исправление", status: "completed", conclusion: "success",
        steps: [{ name: "Запустить локальную модель и подготовить patch", conclusion: "success" }] },
      { name: "Независимая проверка без модели и секретов", status: "completed", conclusion: "success" },
    ],
  };
  const pr = {
    number: 123, user: { login: "github-actions[bot]" },
    base: { ref: "main", repo: { full_name: "spartakdubov059/fam-website" } },
    head: { ref: "codex/fam-run-123", repo: { full_name: "spartakdubov059/fam-website" }, sha: head },
    created_at: openedAt, state: "open", merged: false, merged_at: null,
    draft: false, body: "FAM task ID: `11111111-1111-4111-8111-111111111111`",
  };
  const staleReview = {
    id: 1, user: { login: "spartakdubov059" }, state: "APPROVED",
    submitted_at: "2026-11-26T10:00:00Z", commit_id: head,
  };
  const readFor = (review, timeline = [{ event: "reopened", created_at: reopenedAt }]) =>
    async (path) => {
      if (path.startsWith("/pulls?")) return [pr];
      if (path === "/pulls/123") return pr;
      if (path === "/issues/123/timeline?per_page=100&page=1") return timeline;
      if (path === "/pulls/123/reviews?per_page=100") return [review];
      if (path.startsWith("/actions/workflows/")) return { workflow_runs: [] };
      throw new Error("Unexpected lifecycle evidence path");
    };
  const stale = await collectCoderLifecycle({
    runs: [baseRun], repository: "spartakdubov059/fam-website", read: readFor(staleReview),
  });
  assert.equal(stale.rows[0].review_history_complete, true);
  assert.equal(stale.rows[0].reopened_at, new Date(Date.parse(reopenedAt)).toISOString());
  assert.equal(stale.rows[0].owner_approved, false);

  const fresh = await collectCoderLifecycle({
    runs: [baseRun], repository: "spartakdubov059/fam-website",
    read: readFor({ ...staleReview, submitted_at: "2026-11-26T10:40:00Z" }),
  });
  assert.equal(fresh.rows[0].owner_approved, true);

  const incomplete = await collectCoderLifecycle({
    runs: [baseRun], repository: "spartakdubov059/fam-website",
    read: readFor({ ...staleReview, submitted_at: "2026-11-26T10:40:00Z" }, null),
  });
  assert.equal(incomplete.rows[0].review_history_complete, false);
  assert.equal(incomplete.rows[0].owner_approved, false);
});

test("Lifecycle persistence uses report classification and surfaces resolver failures", async () => {
  const approved = {
    task_id: "11111111-1111-4111-8111-111111111111",
    pr_number: 123, head_sha: "a".repeat(40), pr_created: true,
    pr_state: "open", merged: false, draft: false, owner_approved: true,
    independent_review: true, base_current: true,
    branch_ci: "verified", postmerge: "unconfirmed",
  };
  assert.deepEqual(lifecycleStagesForRow(approved).map((stage) => stage.stage), ["owner_approved"]);
  const rejected = [{ ...approved }];
  await persistLifecycleRows(rejected, async () => ({ ok: true, resolved: false }));
  assert.equal(rejected[0].persistence.status, "rejected");
  assert.equal(rejected[0].persistence.stage, "owner_approved");
  const failed = [{ ...approved }];
  await persistLifecycleRows(failed, async () => { throw new Error("network failure"); });
  assert.equal(failed[0].persistence.status, "failed");
  const report = formatCoderLifecycle({ rows: rejected });
  assert.match(report, /Supabase отклонил переход/);

  const merged = {
    ...approved, pr_state: "merged", merged: true,
    merge_commit_sha: "b".repeat(40), postmerge: "verified",
  };
  assert.deepEqual(lifecycleStagesForRow(merged).map((stage) => stage.stage),
    ["owner_approved", "merged", "postmerge_verified"]);
  assert.equal(lifecycleStagesForRow({ ...merged, owner_approved: false }).length, 0);
});

test("Lifecycle migration preserves reopen and failed-CI recovery transitions", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261126195410_fam_agent_coder_lifecycle_resolution.sql", import.meta.url), "utf8");
  assert.match(migration, /for update/);
  assert.match(migration, /v_status := 'in_progress';[\s\S]*?Merge-коммит не прошёл/);
  assert.match(migration, /PR закрыт без merge; требуется повторно проверить reopened PR/);
  assert.match(migration, /PR закрыт без merge[\s\S]*?v_status := 'in_progress'/);
  assert.match(migration, /metadata->>'stage' = 'owner_approved'/);
  assert.match(migration, /revoke all on function public\.resolve_fam_agent_coder_lifecycle/);
  assert.match(migration, /grant execute on function public\.resolve_fam_agent_coder_lifecycle[\s\S]*?to service_role/);
  assert.match(migration, /p_worker_id is distinct from 'fam-agent-integrator-v1'/);
  assert.match(migration, /v_lifecycle_state := 'closed_unmerged';\s*v_head_sha := p_head_sha;/);
  const edge = readFileSync(new URL("../../supabase/functions/fam-agent-coder-bridge/index.ts", import.meta.url), "utf8");
  const governance = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  const qwenWorkflow = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  assert.match(edge, /FAM_AGENT_INTEGRATOR_TOKEN/);
  assert.match(edge, /body\.action === "resolve" \? INTEGRATOR_TOKEN : WORKER_TOKEN/);
  assert.match(edge, /p_worker_id: INTEGRATOR_ID/);
  assert.match(governance, /FAM_AGENT_INTEGRATOR_TOKEN: \$\{\{ secrets\.FAM_AGENT_INTEGRATOR_TOKEN \}\}/);
  assert.doesNotMatch(qwenWorkflow, /FAM_AGENT_INTEGRATOR_TOKEN/);
  const coderBridge = readFileSync(new URL("../../scripts/fam-agent-bridge.mjs", import.meta.url), "utf8");
  assert.match(coderBridge, /const integratorToken = process\.env\.FAM_AGENT_INTEGRATOR_TOKEN/);
  assert.match(coderBridge, /resolutionStages\.has\(stage\)[\s\S]*?bridgeRequest\(\{ url, token: integratorToken/);
});

test("Lifecycle fails closed when decisive owner review evidence is malformed or duplicated", () => {
  const head = "a".repeat(40);
  const owner = "spartakdubov059";
  const approval = {
    id: 1, user: { login: owner }, state: "APPROVED",
    submitted_at: "2026-11-26T10:00:00Z", commit_id: head,
  };
  const revoked = { ...approval, id: 2, state: "CHANGES_REQUESTED" };
  for (const review of [
    { ...revoked, submitted_at: null },
    { ...revoked, id: 1 },
    { ...revoked, id: null },
    { ...revoked, user: null },
    { ...revoked, state: "UNKNOWN" },
    null,
  ]) assert.equal(ownerApproval([approval, review], owner, head), false);
  assert.equal(ownerApproval([approval, { ...revoked, state: "PENDING", submitted_at: null }], owner, head), true);
  assert.equal(ownerApproval([approval], owner, head), true);
});

test("llama loader smoke is opt-in and does not enqueue tasks or load model weights", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url), "utf8");
  const lines = workflow.split("\n");
  const jobsIndex = lines.indexOf("jobs:");
  const start = lines.findIndex((line, index) => index > jobsIndex && line === "  qwen_loader_smoke:");
  const nextJob = lines.findIndex((line, index) => index > start && /^  [a-z_]+:$/.test(line));
  const job = lines.slice(start, nextJob < 0 ? undefined : nextJob).join("\n");
  assert.match(workflow, /qwen_loader_smoke:\n\s+description:.*без весов модели и Supabase[\s\S]*?type: boolean[\s\S]*?default: false/);
  assert.match(job, /if: github\.event_name == 'workflow_dispatch' && inputs\.qwen_loader_smoke == true/);
  assert.match(job, /2a4daf0e08d6a9b6993ee0d4a9a3cfc35a6f405c-v2/);
  assert.match(job, /libllama-server-impl\.so/);
  assert.match(job, /env -i[\s\S]*?LD_LIBRARY_PATH="\$INFERENCE_HOME"[\s\S]*?"\$INFERENCE_SERVER" --help/);
  assert.match(job, /timeout 20s/);
  assert.doesNotMatch(job, /FAM_AGENT_WORKER_TOKEN|FAM_AGENT_BRIDGE_URL|FAM_CODER_TASK_ID|\.gguf|Qwen3\.8|node scripts\/fam-agent-governance\.mjs/);
});
