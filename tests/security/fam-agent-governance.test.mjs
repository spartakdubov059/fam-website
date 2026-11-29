import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  REPORT_MARKER,
  areCoderRunsComplete,
  buildCoderRunsPath,
  findDisputes,
  inspectAgents,
  proposeRecruitment,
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
} from "../../scripts/fam-agent-governance.mjs";
import { mapInspectorWarning } from "../../scripts/fam-governance-bridge.mjs";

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
      { name: "Локальная модель готовит исправление", conclusion: "success",
        started_at: earlier(0), completed_at: earlier(0),
        steps: [{ name: "Запустить локальную модель и подготовить patch", conclusion: "success" }] },
      { name: "Независимая проверка без модели и секретов", conclusion: qaConclusion },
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

test("Qwen retry recovery is restricted to recent infrastructure signals and retires stale queue entries", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261123210000_fam_qwen_retry_scope_and_stale_queue.sql", import.meta.url), "utf8");
  assert.match(migration, /task_key'='audit_agent_infrastructure/);
  assert.match(migration, /created_at >= pg_catalog\.now\(\)-interval '7 days'/);
  assert.match(migration, /status='queued' and t\.created_at < pg_catalog\.now\(\)-interval '7 days'/);
  assert.match(migration, /age of queue|устарело в очереди/);
  assert.ok(migration.indexOf("if p_worker_id is distinct") < migration.indexOf("with stale_queued"));
});

test("Qwen model failures are retried only within the configured attempt budget", () => {
  const migration = readFileSync(new URL("../../supabase/migrations/20261123203000_fam_qwen_bounded_failure_retry.sql", import.meta.url), "utf8");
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
  const migration = readFileSync(new URL("../../supabase/migrations/20261123220000_fam_qwen_runtime_smoke_dedupe.sql", import.meta.url), "utf8");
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

test("RECRUITER proposes a role only for demonstrated repeated gaps", () => {
  assert.deepEqual(proposeRecruitment(), []);
  assert.deepEqual(proposeRecruitment({ disputes: [{}, {}], warnings: [] }), []);
  const proposed = proposeRecruitment({
    disputes: [{}, {}, {}],
    warnings: [
      { code: "repeated_failures", count: 3 },
      { code: "stale_prs", count: 4 },
    ],
  });
  assert.deepEqual(proposed.map((p) => p.key),
    ["integration_specialist", "coder_diagnostician", "pr_triage"]);
  assert.ok(proposed.every((p) => /без /.test(p.permissions)));
});

test("RECRUITER reports no signal only after complete source checks", () => {
  assert.deepEqual(buildRecruiterStaffSignal({ proposals: [], sourcesComplete: false }), {
    state: "no_data",
    evidence_count: 0,
    detail: "проверка потребности в новых ролях неполная; отсутствие предложений не считается отсутствием сигнала",
  });
  assert.equal(buildRecruiterStaffSignal({ proposals: [], sourcesComplete: true }).state, "checked_no_signal");
  const proposal = { key: "coder_diagnostician" };
  const partial = buildRecruiterStaffSignal({ proposals: [proposal], sourcesComplete: false });
  assert.equal(partial.state, "confirmed");
  assert.equal(partial.evidence_count, 1);
  assert.match(partial.detail, /остальные источники проверены не полностью/);
  assert.equal(buildRecruiterStaffSignal({ proposals: [{}], sourcesComplete: true }).state, "no_data");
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

test("INSPECTOR flags failed post-merge workflows without triggering rollback", () => {
  const warnings = inspectPostMerge({ runs: [{ conclusion: "failure", event: "push", created_at: earlier(1) }], now: NOW });
  assert.equal(warnings[0].code, "postmerge_workflow_failure");
  assert.deepEqual(inspectPostMerge({ runs: [{ conclusion: "success", event: "push", created_at: earlier(1) }], now: NOW }), []);
  assert.equal(typeof summarizeQwenRuns, "function");
  assert.equal(typeof summarizeAgentQueue, "function");
});
