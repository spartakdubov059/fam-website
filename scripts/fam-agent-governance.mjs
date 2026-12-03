Warning: truncated output (original token count: 18344)
Total output lines: 1179

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildIntegrationPlan, formatIntegrationPlan } from "./fam-integration-coordinator.mjs";
import { appendLegalDraftObservation, appendLegalEvidenceObservation, enqueueInspectorTask, fetchAgentMetrics, fetchDevelopmentAdvisorSnapshots, fetchLegalDraftBaseline, fetchLegalDraftSummary, fetchLegalEvidenceBaseline, fetchLegalEvidenceSummary, fetchModerationSummary, fetchQueueHealth, inspectQueueHealth, mapInspectorWarning, validateLegalEvidenceSummaryResponse } from "./fam-governance-bridge.mjs";
import { buildDevelopmentAdvisor, renderDevelopmentAdvisor } from "./fam-development-advisor.mjs";
import { monitorMinjustDocuments } from "./fam-legal-minjust-monitor.mjs";
import { monitorRegulationDrafts } from "./fam-regulation-draft-monitor.mjs";
import { runInspectorPipeline } from "./fam-agent-orchestration.mjs";
import { areInspectorSourcesComplete, buildCoderStaffSignals, buildInspectorStaffSignal, renderStaffSnapshot } from "./fam-agent-staff-snapshot.mjs";
import {
  collectCoderLifecycle,
  formatCoderLifecycle,
  lifecycleStagesForRow,
  persistLifecycleRows,
} from "./fam-agent-lifecycle.mjs";
import { bridgeRequest } from "./fam-agent-bridge.mjs";

export const REPORT_MARKER = "<!-- fam-governance-control-tower-v1 -->";
const METRIC_GROUP_LABELS = Object.freeze({
  orchestrator: "координация",
  technical: "технические задачи",
  database: "база данных",
  moderation: "модерация",
  safety: "безопасность",
  quality: "качество",
  growth: "развитие",
});
const DAY = 86_400_000;
const MAX_PRS = 25;
const CORE_WORKFLOW = "fam-codex-developer.yml";
const CODER_RUNS_PAGE_SIZE = 100;
const CODER_RUNS_MAX_PAGES = 5;
const CODER_RUNS_DETAIL_LIMIT = 20;
const CODER_RUNS_LOOKBACK_MS = 7 * DAY;
const CODER_JOB = "Локальная модель готовит исправление";

export function describeInspectorPipelineResult(pipeline = {}) {
  if (pipeline.status === "admission_deferred") {
    return { text: "; новое поручение отложено: " + (pipeline.reason || "unknown") + "; существующая очередь сохраняется", warnings: [] };
  }
  if (pipeline.status === "inspector_denied") {
    return { text: "; постановка остановлена проверкой полномочий INSPECTOR: " + (pipeline.reason || "unknown"), warnings: [] };
  }
  if (pipeline.status === "queue_response_unverified") {
    return {
      text: "; ответ очереди не подтверждён; повторная постановка и запуск Qwen не выполнялись",
      warnings: [{
        code: "inspector_handoff_unconfirmed", severity: "medium", count: 1,
        message: "Результат постановки INSPECTOR в очередь не подтверждён; автоматический повтор не выполнялся",
      }],
    };
  }
  if (pipeline.status === "queue_not_created") {
    return { text: "; новое задание не создано (дубликат или отказ очереди)", warnings: [] };
  }
  if (pipeline.status === "dispatch_denied") {
    return { text: "; Qwen не запущен: проверка полномочий Босса отклонила ответ очереди", warnings: [] };
  }
  if (pipeline.status === "dispatch_unconfirmed") {
    return {
      text: "; принятие запуска GitHub не подтверждено; повторный dispatch не выполнялся",
      warnings: [{
        code: "inspector_handoff_unconfirmed", severity: "medium", count: 1,
        message: "INSPECTOR создал задачу, но принятие запуска Qwen не подтверждено; требуется сверка очереди и Actions",
      }],
    };
  }
  if (pipeline.status === "dispatched") {
    return { text: "; очередь подтвердила задание; GitHub принял запрос запуска Qwen", warnings: [] };
  }
  return { text: "", warnings: [] };
}

export function summarizeQwenRuns(runs = []) {
  const rows = [];
  for (const run of runs) {
    const job = (run.jobs || []).find((item) => item.name === CODER_JOB);
    if (!job) continue;
    const duration = Math.max(0, dateMs(job.completed_at || run.updated_at) - dateMs(job.started_at || run.created_at));
    const modelOutcome = (job.steps || []).find((step) => step.name === "Запустить локальную модель и подготовить patch")?.conclusion;
    const preflight = (job.steps || []).find((step) => step.name === "Проверить настройки затрат до сборки модели");
    const modelDownload = (job.steps || []).find((step) => step.name === "Скачать бесплатную модель с лицензией Apache 2.0");
    const noTask = job.status === "completed" && job.conclusion === "success" &&
      preflight?.conclusion === "success" && modelDownload?.conclusion === "skipped" && modelOutcome !== "success";
    const verifyJob = (run.jobs || []).find((item) => item.name === "Независимая проверка без модели и секретов");
    rows.push({
      status: job.conclusion || job.status || run.conclusion || run.status || "unknown",
      duration_ms: duration,
      no_task: noTask,
      model_outcome: modelOutcome || "not_run",
      generated: modelOutcome === "success" && Boolean(verifyJob) && verifyJob.conclusion !== "skipped",
      no_patch: job.status === "completed" && job.conclusion === "success" && modelOutcome === "success" &&
        verifyJob?.status === "completed" && verifyJob.conclusion === "skipped",
      result_unconfirmed: modelOutcome === "success" &&
        !(job.status === "completed" && job.conclusion === "success" && verifyJob?.status === "completed" && verifyJob.conclusion === "skipped") &&
        !(verifyJob?.status === "completed" && ["success", "failure"].includes(verifyJob.conclusion)),
      qa_passed: modelOutcome === "success" && verifyJob?.status === "completed" && verifyJob.conclusion === "success",
      qa_failed: modelOutcome === "success" && verifyJob?.status === "completed" && verifyJob.conclusion === "failure",
      qa_unconfirmed: modelOutcome === "success" &&
        !(job.status === "completed" && job.conclusion === "success" && verifyJob?.status === "completed" && verifyJob.conclusion === "skipped") &&
        !(verifyJob?.status === "completed" && ["success", "failure"].includes(verifyJob.conclusion)),
      pr_created: modelOutcome === "success" && verifyJob?.status === "completed" && verifyJob.conclusion === "success" &&
        (run.jobs || []).some((item) => item.name === "Подготовить PR и проверить исправление без публикации" &&
          item.status === "completed" && item.conclusion === "success"),
      estimated_runner_minutes: (run.jobs || []).reduce((sum, item) => {
        const milliseconds = Math.max(0, dateMs(item.completed_at || run.updated_at) - dateMs(item.started_at || run.created_at));
        return sum + Math.ceil(milliseconds / 60_000);
      }, 0),
    });
  }
  const count = (predicate) => rows.filter(predicate).length;
  const sorted = rows.map((row) => row.duration_ms).sort((a, b) => a - b);
  return Object.freeze({
    runs: rows.length,
    successful: count((row) => row.status === "success"),
    failed: count((row) => row.status === "failure"),
    no_task: count((row) => row.no_task),
    model_generated: count((row) => row.generated),
    model_no_patch: count((row) => row.no_patch),
    model_result_unconfirmed: count((row) => row.result_unconfirmed),
    qa_passed: count((row) => row.qa_passed),
    qa_failed: count((row) => row.qa_failed),
    qa_unconfirmed: count((row) => row.qa_unconfirmed),
    pr_created: count((row) => row.pr_created),
    estimated_runner_minutes: rows.reduce((sum, row) => sum + row.estimated_runner_minutes, 0),
    p95_duration_minutes: sorted.length ? Math.ceil(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] / 60_000) : 0,
  });
}

export function buildCoderRunsPath(now = Date.now(), page = 1) {
  if (!Number.isFinite(now) || !Number.isSafeInteger(page) || page < 1 || page > CODER_RUNS_MAX_PAGES) {
    throw new Error("Invalid bounded coder telemetry query.");
  }
  const createdAfter = new Date(now - CODER_RUNS_LOOKBACK_MS).toISOString();
  const query = new URLSearchParams({
    branch: "main",
    created: ">=" + createdAfter,
    per_page: String(CODER_RUNS_PAGE_SIZE),
    page: String(page),
  });
  return "/actions/workflows/" + CORE_WORKFLOW + "/runs?" + query.toString();
}

export function areCoderRunsComplete({
  totalCount, listedRuns = [], detailedRuns = [], pagesComplete = false,
} = {}) {
  if (!Number.isSafeInteger(totalCount) || totalCount < 0 ||
      !Array.isArray(listedRuns) || totalCount !== listedRuns.length ||
      !Array.isArray(detailedRuns) || detailedRuns.length !== Math.min(listedRuns.length, CODER_RUNS_DETAIL_LIMIT) ||
      pagesComplete !== true) return false;
  const ids = listedRuns.map((run) => run?.id);
  return ids.every((id) => Number.isSafeInteger(id) && id > 0) &&
    new Set(ids).size === ids.length &&
    detailedRuns.every((run) => run?.jobs_complete === true);
}

export function summarizeAgentQueue(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row.agent_key !== "string" ||
        !["completed", "failed", "queued", "claimed", "in_progress", "blocked", "cancelled"].includes(row.status)) continue;
    const item = map.get(row.agent_key) || { agent: row.agent_key, total: 0, completed: 0, failed: 0, active: 0 };
    const count = Number(row.count);
    if (!Number.isSafeInteger(count) || count < 0 || count > 10_000_000) continue;
    item.total += count;
    if (row.status === "completed") item.completed += count;
    if (row.status === "failed") item.failed += count;
    if (["queued", "claimed", "in_progress"].includes(row.status)) item.active += count;
    map.set(row.agent_key, item);
  }
  return Object.freeze([...map.values()].map((item) => Object.freeze(item)));
}

export function inspectPostMerge({ runs = [], deployments = [], now = Date.now() } = {}) {
  const warnings = [];
  const failed = runs.filter((run) => run.conclusion === "failure" && run.event === "push" && now - dateMs(run.created_at) <= 7 * DAY);
  if (failed.length) warnings.push({ code: "postmerge_workflow_failure", severity: "high", count: failed.length, message: "Проверки после объединения PR завершились ошибкой" });
  const badDeployments = deployments.filter((item) => ["error", "failure", "inactive", "in_progress"].includes(item.state));
  if (badDeployments.length) warnings.push({ code: "postmerge_deployment", severity: "high", count: badDeployments.length, message: "Развёртывание после объединения PR требует внимания" });
  return warnings;
}

function dateMs(value) {
  const result = Date.parse(value || "");
  return Number.isFinite(result) ? result : 0;
}

export function formatMoscowTimestamp(value = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return parts.day + "." + parts.month + "." + parts.year + " " + parts.hour + ":" + parts.minute + " МСК";
}

export function shouldPublishGovernanceReport({ eventName = "", disputes = [], warnings = [], proposals = [] } = {}) {
  return eventName === "schedule" || disputes.length > 0 || warnings.length > 0 || proposals.length > 0;
}

export function classifyPullEvidence({ complete = false, disputes = [], pulls = [] } = {}) {
  if (!complete) {
    return {
      arbiter: { state: "no_data", evidence_count: 0, detail: "список PR или перечень их файлов загружен не полностью" },
      integrator: { state: "no_data", evidence_count: 0, detail: "список PR или перечень их файлов загружен не полностью" },
    };
  }
  return {
    arbiter: disputes.length
      ? { state: "confirmed", evidence_count: disputes.length, detail: "обнаружены пересечения файлов между PR" }
      : { state: "checked_no_signal", evidence_count: 0, detail: "в полной выборке PR пересечений файлов не обнаружено" },
    integrator: pulls.length
      ? { state: "confirmed", evidence_count: pulls.length, detail: "план проверки построен по " + pulls.length + " PR; сам по себе он не подтверждает merge" }
      : { state: "checked_no_signal", evidence_count: 0, detail: "полная выборка не содержит открытых PR для плана внедрения" },
  };
}

function clean(value, maxLength = 150) {
  return String(value ?? "")
    .replace(/[\r\n\t\u0000-\u001f]/g, " ")
    .replace(/[&<>"'|*_~#\[\]()]/g, (ch) => "&#" + ch.charCodeAt(0) + ";")
    .trim()
    .slice(0, maxLength);
}

export function renderBossBrief({ disputes = [], warnings = [], proposals = [], queueHealth = null,
  queueLink = "not_configured", legalEvidenceSummary = null, legalEvidenceLink = "not_configured",
  moderationSummary = null, moderationLink = "not_configured", qwenMetrics = null,
  count = 0, limited = false } = {}) {
  const highWarnings = warnings.filter((item) => item?.severity === "high").length;
  const mediumWarnings = warnings.filter((item) => item?.severity === "medium").length;
  const highRiskDisputes = disputes.filter((item) => item?.highRisk === true).length;
  const queueAvailable = queueLink === "connected" && queueHealth !== null;
  const legalRowsValid = Array.isArray(legalEvidenceSummary) && legalEvidenceSummary.length === 2;
  const legalAvailable = legalEvidenceLink === "connected" && legalRowsValid && legalEvidenceSummary.every((row) =>
    row && ["source_checked", "change_detected"].includes(row.latest_status)
  );
  const legalChangeDetected = legalAvailable && legalEvidenceSummary.some((row) => row.latest_status === "change_detected");
  const moderationAvailable = moderationLink === "connected" && moderationSummary !== null;
  const moderationSuppressed = moderationAvailable && moderationSummary.total_bucket === "suppressed";
  const qwenUnconfirmed = Number.isSafeInteger(qwenMetrics?.model_result_unconfirmed) &&
    qwenMetrics.model_result_unconfirmed >= 0 ? qwenMetrics.model_result_unconfirmed : null;
  const qaFailed = Number.isSafeInteger(qwenMetrics?.qa_failed) && qwenMetrics.qa_failed >= 0
    ? qwenMetrics.qa_failed : null;
  const qaUnconfirmed = Number.isSafeInteger(qwenMetrics?.qa_unconfirmed) && qwenMetrics.qa_unconfirmed >= 0
    ? qwenMetrics.qa_unconfirmed : null;
  const sourcesUnknown = !queueAvailable || !legalAvailable || !moderationAvailable || !qwenMetrics ||
    qwenUnconfirmed === null || qaFailed === null || qaUnconfirmed === null || moderationSuppressed;
  const queueIssues = queueAvailable && (queueHealth.failed_last_24h > 0 || queueHealth.expired_leases > 0);
  const status = highWarnings || highRiskDisputes || queueIssues || legalChangeDetected || qwenUnconfirmed > 0 || qaFailed > 0
    ? "требует внимания"
    : limited || sourcesUnknown
      ? "данные неполные; готовность не подтверждена"
      : "проверенные источники без критического сигнала";
  const queue = queueAvailable
    ? "ожидают " + queueHealth.queued + ", выполняются " + queueHealth.in_progress +
      ", ошибки за сутки " + queueHealth.failed_last_24h + ", просроченные аренды " + queueHealth.expired_leases
    : "не подтверждена";
  let nextStep = "Продолжить наблюдение; отсутствие новых сигналов не означает, что исправления внедрены.";
  if (highWarnings) nextStep = "Разобрать подтверждённые предупреждения высокой важности.";
  else if (highRiskDisputes) nextStep = "Сверить PR, затрагивающие защищённые файлы.";
  else if (queueIssues) nextStep = "Разобрать сбои и просроченные аренды очереди.";
  else if (qaFailed > 0) nextStep = "Разобрать ошибки задания независимой QA; причина может быть в проверке или её инфраструктуре.";
  else if (qaUnconfirmed > 0) nextStep = "Дождаться или выяснить состояние независимой QA для подготовленных patch.";
  else if (qwenUnconfirmed > 0) nextStep = "Разобрать запуски Qwen, для которых этапы результата не подтверждены.";
  else if (limited) nextStep = "Повторить обзор после восстановления полной выборки.";
  else if (sourcesUnknown) nextStep = "Восстановить недоступные источники; их отсутствие не считать нулевой статистикой.";
  else if (proposals.length) nextStep = "Рассмотреть предложения штаба; они не применяются автоматически.";
  return [
    "## Кратко для Босса",
    "- Состояние: " + status + (count ? "; проверено PR: " + count : "" ) + ".",
    "- Сигналы: высокая важность — " + highWarnings + ", средняя — " + mediumWarnings + "; пересечения PR — " + disputes.length + " (защищённых — " + highRiskDisputes + ").",
    "- Очередь Supabase: " + queue + ".",
    "- Qwen: " + (qwenMetrics
      ? "запусков " + qwenMetrics.runs + ", анализ без patch " + qwenMetrics.model_no_patch +
        ", patch " + qwenMetrics.model_generated + ", результат не подтверждён " +
        (qwenUnconfirmed === null ? "метрика отсутствует" : qwenUnconfirmed) +
        ", QA пройдена " + qwenMetrics.qa_passed +
        ", задача QA завершилась ошибкой " + (qaFailed === null ? "метрика отсутствует" : qaFailed) +
        ", QA не подтверждена " + (qaUnconfirmed === null ? "метрика отсутствует" : qaUnconfirmed) +
        ", PR " + qwenMetrics.pr_created
      : "метрики не подтверждены") + ".",
    "- LEGAL: " + (legalChangeDetected ? "обнаружено изменение; требуется проверка человека" : legalAvailable ? "техническая сводка доступна; решения остаются на проверке человека" : "данные не подтверждены") +
      "; MODERATOR: " + (moderationSuppressed ? "агрегат подавлен порогом приватности" : moderationAvailable ? "агрегат доступен" : "данные не подтверждены") + ".",
    "- Предложения к рассмотрению: " + proposals.length + "; автоматически не утверждаются.",
    "- Следующий шаг: " + nextStep,
  ].join("\n");
}

function sortedNumbers(numbers) {
  return [...new Set(numbers)].sort((a, b) => a - b);
}

export function findDisputes(pulls = []) {
  const result = [];
  for (let i = 0; i …8344 tokens truncated…-version": "2022-11-28",
      "content-type": "application/json",
      ...options.headers,
    },
  });
  if (!response.ok) {
    throw new Error("GitHub API: HTTP " + response.status + " при " + path.split("?")[0]);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function publishIssue(report, token) {
  const existing = await api("/issues?state=open&per_page=100", token);
  if (!Array.isArray(existing) || existing.length === 100) {
    throw new Error("Недостаточно данных для безопасного поиска уже созданного отчёта.");
  }
  const found = existing.find((issue) =>
    !issue.pull_request && typeof issue.body === "string" &&
    issue.body.includes(REPORT_MARKER)
  );
  const title = "FAM: ежедневный доклад штаба агентов";
  if (found) {
    await api("/issues/" + found.number, token, {
      method: "PATCH",
      body: JSON.stringify({ title, body: report }),
    });
    return "Обновлена задача #" + found.number;
  }
  const created = await api("/issues", token, {
    method: "POST",
    body: JSON.stringify({ title, body: report }),
  });
  return "Создана задача #" + created.number;
}

export async function main() {
  const token = process.env.GH_TOKEN;
  if (!token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(process.env.GITHUB_REPOSITORY || "")) {
    throw new Error("Отсутствует токен GitHub Actions или корректное имя репозитория.");
  }
  const prs = await api("/pulls?state=open&per_page=100", token);
  if (!Array.isArray(prs)) throw new Error("Некорректный список PR.");
  const selected = prs.slice(0, MAX_PRS);
  const pulls = await Promise.all(selected.map(async (pr) => {
    const files = await api("/pulls/" + pr.number + "/files?per_page=100", token);
    if (!Array.isArray(files) || files.length === 100) {
      return { ...pr, files: null };
    }
    return { ...pr, files: files.map((f) => f.filename).filter((f) => typeof f === "string") };
  }));
  const coderRunsNow = Date.now();
  const firstWorkflowPage = await api(buildCoderRunsPath(coderRunsNow, 1), token);
  if (!Number.isSafeInteger(firstWorkflowPage?.total_count) || firstWorkflowPage.total_count < 0 ||
      !Array.isArray(firstWorkflowPage.workflow_runs) || firstWorkflowPage.workflow_runs.length > CODER_RUNS_PAGE_SIZE) {
    throw new Error("Не удалось получить запуски кодера.");
  }
  const workflowPageCount = Math.max(1, Math.ceil(firstWorkflowPage.total_count / CODER_RUNS_PAGE_SIZE));
  const workflowPagesToFetch = Math.min(workflowPageCount, CODER_RUNS_MAX_PAGES);
  const workflowPageResults = await Promise.allSettled(Array.from(
    { length: workflowPagesToFetch - 1 },
    (_, index) => api(buildCoderRunsPath(coderRunsNow, index + 2), token)
  ));
  const workflows = {
    total_count: firstWorkflowPage.total_count,
    workflow_runs: [...firstWorkflowPage.workflow_runs],
    pages_complete: workflowPageCount <= CODER_RUNS_MAX_PAGES,
  };
  for (const result of workflowPageResults) {
    if (result.status !== "fulfilled" || !Array.isArray(result.value?.workflow_runs) ||
        result.value.total_count !== workflows.total_count ||
        result.value.workflow_runs.length > CODER_RUNS_PAGE_SIZE) {
      workflows.pages_complete = false;
      continue;
    }
    workflows.workflow_runs.push(...result.value.workflow_runs);
  }
  workflows.pages_complete = workflows.pages_complete &&
    workflows.workflow_runs.length === workflows.total_count &&
    new Set(workflows.workflow_runs.map((run) => run?.id)).size === workflows.workflow_runs.length;
  const runDetails = await Promise.all(workflows.workflow_runs.slice(0, CODER_RUNS_DETAIL_LIMIT).map(async (run) => {
    try {
      const jobs = await api("/actions/runs/" + run.id + "/jobs?per_page=100", token);
      return { ...run, jobs: Array.isArray(jobs.jobs) ? jobs.jobs : [], jobs_complete: Array.isArray(jobs.jobs) };
    } catch {
      return { ...run, jobs: [], jobs_complete: false };
    }
  }));
  const lifecycle = await collectCoderLifecycle({
    independentReviewers: (process.env.FAM_INDEPENDENT_REVIEWERS || "").split(",").map(name => name.trim()).filter(Boolean),
    runs: runDetails,
    repository: process.env.GITHUB_REPOSITORY,
    read: (path) => api(path, token),
  });
  const disputes = findDisputes(pulls);
  const pullEvidenceComplete = prs.length <= selected.length && pulls.every((pr) => Array.isArray(pr.files));
  const pullStaffSignals = classifyPullEvidence({ complete: pullEvidenceComplete, disputes, pulls });
  const warnings = inspectAgents({ pulls, coderRuns: workflows.workflow_runs });
  const deploymentAuditResults = await Promise.allSettled([
    api("/actions/workflows/fam-domain-sync.yml/runs?branch=main&per_page=20", token),
    api("/actions/workflows/fam-netlify-production.yml/runs?branch=main&per_page=20", token),
  ]);
  const deploymentAuditAvailable = deploymentAuditResults.every((item) => item.status === "fulfilled" && Array.isArray(item.value.workflow_runs));
  const deploymentRuns = deploymentAuditResults.flatMap((item) =>
    item.status === "fulfilled" && Array.isArray(item.value.workflow_runs) ? item.value.workflow_runs : []
  );
  warnings.push(...inspectPostMerge({ runs: deploymentRuns }));
  if (!deploymentAuditAvailable) warnings.push({
    code: "postmerge_audit_unavailable", severity: "medium", count: 1,
    message: "Не удалось проверить состояние CI и развёртывания после объединения PR",
  });
  // The same protected server bridge supplies only predefined aggregate counts.
  // Raw Supabase task payloads and student content never enter GitHub.
  const bridgeUrl = process.env.FAM_AGENT_BRIDGE_URL || "";
  const bridgeToken = process.env.FAM_AGENT_WORKER_TOKEN || "";
  const integratorToken = process.env.FAM_AGENT_INTEGRATOR_TOKEN || "";
  let queueHealth = null;
  let queueLink = "not_configured";
  let agentMetrics = [];
  let developmentAdvisor = buildDevelopmentAdvisor([]);
  let developmentAdvisorLink = "not_configured";
  let moderationSummary = null;
  let moderationLink = "not_configured";
  let legalEvidenceSummary = null;
  let legalEvidenceLink = "not_configured";
  let legalSourceMonitor = { status: "not_configured", new_changes: 0 };
  let legalDraftMonitor = { status: "not_configured", new_changes: 0 };
  let legalDraftSummary = null;
  if (bridgeUrl && bridgeToken) {
    try {
      queueHealth = await fetchQueueHealth({ url: bridgeUrl, token: bridgeToken });
      const metrics = await fetchAgentMetrics({ url: bridgeUrl, token: bridgeToken });
      agentMetrics = summarizeAgentQueue(metrics);
      warnings.push(...inspectQueueHealth(queueHealth));
      queueLink = "connected";
    } catch {
      queueLink = "unavailable";
      warnings.push({
        code: "supabase_bridge_unavailable",
        severity: "medium",
        count: 1,
        message: "Не удалось получить защищённые агрегаты очереди Supabase",
      });
    }
    try {
      const snapshots = await fetchDevelopmentAdvisorSnapshots({ url: bridgeUrl, token: bridgeToken });
      developmentAdvisor = buildDevelopmentAdvisor(snapshots);
      developmentAdvisorLink = "connected";
    } catch {
      developmentAdvisorLink = "unavailable";
      warnings.push({
        code: "development_advisor_metrics_unavailable",
        severity: "medium",
        count: 1,
        message: "Не удалось получить ограниченные дневные агрегаты Советника по развитию",
      });
    }
    try {
      moderationSummary = await fetchModerationSummary({ url: bridgeUrl, token: bridgeToken });
      moderationLink = "connected";
    } catch {
      moderationLink = "unavailable";
      warnings.push({
        code: "moderation_metrics_unavailable",
        severity: "medium",
        count: 1,
        message: "Не удалось получить безопасные агрегаты сигналов модерации",
      });
    }
  } else if (bridgeUrl || bridgeToken) {
    queueLink = "incomplete_configuration";
    warnings.push({
      code: "supabase_bridge_incomplete",
      severity: "medium",
      count: 1,
      message: "Не полностью настроено подключение штаба к защищённой очереди Supabase",
    });
  }
  if (bridgeUrl && integratorToken) {
    try {
      legalSourceMonitor = await monitorMinjustDocuments({
        revision: process.env.GITHUB_SHA,
        getBaseline: (scope) => fetchLegalEvidenceBaseline({ url: bridgeUrl, token: integratorToken, scope }),
        appendObservation: (observation) => appendLegalEvidenceObservation({
          url: bridgeUrl, token: integratorToken, observation,
        }),
      });
      if (legalSourceMonitor.status === "baseline_unavailable") warnings.push({
        code: "legal_source_baseline_unavailable", severity: "medium", count: 1,
        message: "LEGAL: контрольная точка каталога не получена; изменение источника не оценено",
      });
    } catch {
      legalSourceMonitor = { status: "failed", new_changes: 0 };
      warnings.push({
        code: "legal_source_monitor_failed", severity: "medium", count: 1,
        message: "LEGAL: не удалось безопасно завершить сравнение официального каталога; правовой статус неизвестен",
      });
    }
    try {
      legalDraftMonitor = await monitorRegulationDrafts({
        revision: process.env.GITHUB_SHA,
        getBaseline: (scope) => fetchLegalDraftBaseline({ url: bridgeUrl, token: integratorToken, scope }),
        appendObservation: (observation) => appendLegalDraftObservation({
          url: bridgeUrl, token: integratorToken, observation,
        }),
      });
      if (legalDraftMonitor.status === "baseline_unavailable") warnings.push({
        code: "legal_draft_baseline_unavailable", severity: "medium", count: 1,
        message: "LEGAL: контрольная точка каталога проектов недоступна; изменение не оценено",
      });
    } catch {
      legalDraftMonitor = { status: "failed", new_changes: 0 };
      warnings.push({
        code: "legal_draft_monitor_failed", severity: "medium", count: 1,
        message: "LEGAL: проверка каталога проектов не завершена; правовой статус неизвестен",
      });
    }
    try {
      legalDraftSummary = await fetchLegalDraftSummary({ url: bridgeUrl, token: integratorToken });
    } catch {
      warnings.push({
        code: "legal_draft_summary_unavailable", severity: "medium", count: 1,
        message: "LEGAL: невозможно подтвердить ожидающие человеческой проверки изменения проектов",
      });
    }
    try {
      legalEvidenceSummary = await fetchLegalEvidenceSummary({ url: bridgeUrl, token: integratorToken });
      warnings.push(...inspectLegalEvidenceWarnings(legalEvidenceSummary));
      legalEvidenceLink = "connected";
    } catch {
      legalEvidenceLink = "unavailable";
      warnings.push({
        code: "legal_evidence_summary_unavailable",
        severity: "medium",
        count: 1,
        message: "Не удалось получить безопасную сводку наблюдений LEGAL; правовой статус неизвестен",
      });
    }
  } else {
    legalSourceMonitor = { status: "not_configured", new_changes: 0 };
  }
  const lifecycleRowsToPersist = lifecycle.rows.filter((row) => lifecycleStagesForRow(row).length);
  if (lifecycleRowsToPersist.length && bridgeUrl && integratorToken) {
    await persistLifecycleRows(lifecycleRowsToPersist, (stage) =>
      bridgeRequest({
        url: bridgeUrl,
        token: integratorToken,
        body: { action: "resolve", ...stage },
      })
    );
  } else if (lifecycleRowsToPersist.length) {
    for (const row of lifecycleRowsToPersist) row.persistence = { status: "not_configured" };
  }
  for (const row of lifecycleRowsToPersist) {
    if (row.persistence.status !== "saved") {
      warnings.push({
        code: "lifecycle_persistence_failed",
        severity: "high",
        count: 1,
        message: "INTEGRATOR: подтверждённое GitHub состояние не сохранено в Supabase (" +
          row.persistence.status + (row.persistence.stage ? ", " + row.persistence.stage : "") + ")",
      });
    }
  }
  let inspectorOutcome = "Автоматическая постановка не запускалась: нет подтверждённого сигнала или защищённого моста.";
  const syntheticSignal = process.env.GITHUB_EVENT_NAME === "workflow_dispatch"
    ? (process.env.FAM_INSPECTOR_SYNTHETIC_SIGNAL || "none") : "none";
  if (!new Set(["none", "synthetic_ci_workflow_failure", "synthetic_qwen_runtime_smoke"]).has(syntheticSignal)) {
    throw new Error("Недопустимый код синтетического сигнала INSPECTOR.");
  }
  let selectedSignal = null;
  if (syntheticSignal === "synthetic_ci_workflow_failure" || syntheticSignal === "synthetic_qwen_runtime_smoke") {
    selectedSignal = {
      signal_code: "synthetic_ci_workflow_failure",
      source: "synthetic_test",
      confirmed: true,
      source_verified: true,
      occurrences: 1,
      event_id: (syntheticSignal === "synthetic_qwen_runtime_smoke" ? "runtime_smoke:" : "synthetic:") + (process.env.GITHUB_RUN_ID || "missing"),
    };
    inspectorOutcome = "Синтетическое испытание INSPECTOR: CI-сигнал тестовый, ошибка сайта не создавалась.";
  } else if (bridgeUrl && bridgeToken) {
    const candidate = warnings.map(mapInspectorWarning).find(Boolean);
    if (candidate) {
      selectedSignal = {
        ...candidate,
        event_id: "github:" + (process.env.GITHUB_RUN_ID || "missing") + ":" + candidate.signal_code,
      };
    }
  }
  if (selectedSignal && bridgeUrl && bridgeToken) {
    const pipeline = await runInspectorPipeline({
      signal: selectedSignal,
      scope: "FAM_CURRENT",
      readQueueHealth: () => fetchQueueHealth({ url: bridgeUrl, token: bridgeToken }),
      enqueue: (signal) => enqueueInspectorTask({
        url: bridgeUrl,
        token: bridgeToken,
        signalCode: signal.signal_code,
        eventId: signal.event_id,
        occurrences: signal.occurrences,
      }),
      dispatch: () => api("/actions/workflows/fam-codex-developer.yml/dispatches", token, {
        method: "POST",
        body: JSON.stringify({ ref: "main" }),
      }),
    });
    const outcome = describeInspectorPipelineResult(pipeline);
    inspectorOutcome += outcome.text;
    warnings.push(...outcome.warnings);
  }
  const qwenMetrics = summarizeQwenRuns(runDetails);
  const integrationPlan = buildIntegrationPlan({
    pulls, disputes,
    limited: prs.length > selected.length || pulls.some((p) => p.files === null),
  });
  const coderRunsComplete = areCoderRunsComplete({
    totalCount: workflows.total_count,
    listedRuns: workflows.workflow_runs,
    detailedRuns: runDetails,
    pagesComplete: workflows.pages_complete,
  });
  const proposals = proposeRecruitment({ disputes, warnings, activeRoles: ["integration_specialist"] });
  const teamImprovementReview = proposeTeamImprovements({
    disputes, warnings, pullEvidenceComplete, coderRunsComplete,
  });
  const inspectorSourcesComplete = areInspectorSourcesComplete({
    pullEvidenceComplete,
    deploymentAuditAvailable,
    queueLink,
    coderRunsComplete,
  });
  const coderStaffSignals = buildCoderStaffSignals(qwenMetrics, coderRunsComplete);
  const staffSignals = {
    arbiter: pullStaffSignals.arbiter,
    inspector: buildInspectorStaffSignal({ warnings, sourcesComplete: inspectorSourcesComplete }),
    ...coderStaffSignals,
    integrator: pullStaffSignals.integrator,
    recruiter: buildRecruiterStaffSignal({
      proposals,
      sourcesComplete: pullEvidenceComplete && coderRunsComplete,
    }),
    legal: summarizeLegalStaffSignal(legalEvidenceSummary, legalEvidenceLink),
    development_advisor: {
      state: developmentAdvisorLink === "connected" ? developmentAdvisor.state : "no_data",
      evidence_count: developmentAdvisorLink === "connected" ? developmentAdvisor.proposals.length : 0,
      detail: developmentAdvisorLink === "connected"
        ? "проверены дневные агрегаты FAM_CURRENT" +
          (developmentAdvisor.idea_data_state === "partial" ? "; данные очереди идей частично отсутствуют или скрыты" : "") +
          "; гипотезы переданы Боссу без автоматической постановки задач"
        : "агрегированный источник Советника не подключён или недоступен; работа не подтверждена",
    },
    moderator: {
      state: moderationLink !== "connected" || moderationSummary?.total_bucket === "suppressed"
        ? "no_data"
        : moderationSummary?.total_bucket === "none" ? "checked_no_signal" : "confirmed",
      evidence_count: moderationLink === "connected" && moderationSummary?.total_bucket !== "suppressed" ? 1 : 0,
      detail: moderationLink !== "connected"
        ? "защищённые агрегаты модерации не подключены или недоступны"
        : moderationSummary.total_bucket === "suppressed"
          ? "сигналов меньше пяти; из-за порога приватности вывод невозможен"
          : moderationSummary.total_bucket === "none"
            ? "проверен 7-дневный агрегат FAM_CURRENT; сигналов нет"
            : "проверен 7-дневный агрегат FAM_CURRENT; сигналы не трактуются как подтверждённые нарушения",
    },
  };
  const report = makeReport({
    disputes, warnings, proposals, teamImprovementReview, integrationPlan, queueHealth, queueLink, agentMetrics,
    qwenMetrics, developmentAdvisor, legalEvidenceSummary, legalEvidenceLink, legalSourceMonitor,
    legalDraftMonitor, legalDraftSummary, moderationSummary, moderationLink,
    developmentScopes: {
      FAM_CURRENT: developmentAdvisorLink === "connected" ? developmentAdvisor.state : "no_data",
      FAM_RU: "no_data",
    },
    staffSignals, count: selected.length,
    limited: prs.length > selected.length || pulls.some((p) => p.files === null),
  }) + "\n" + formatCoderLifecycle(lifecycle) +
    "\n## INSPECTOR → Qwen\n" + inspectorOutcome + "\n";
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(process.env.GITHUB_STEP_SUMMARY, report + "\n");
  }
  process.stdout.write("FAM governance: конфликтов " + disputes.length +
    ", предупреждений " + warnings.length + ", предложений " + proposals.length + "\n");
  if (shouldPublishGovernanceReport({
    eventName: process.env.GITHUB_EVENT_NAME,
    disputes, warnings, proposals,
  })) {
    process.stdout.write(await publishIssue(report, token) + "\n");
  } else {
    process.stdout.write("Новых сигналов нет, отдельный issue не создаётся.\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write("FAM governance: " + err.message + "\n");
    process.exitCode = 1;
  });
}
