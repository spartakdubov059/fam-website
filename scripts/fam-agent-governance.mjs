import { runModeratorSyntheticQa, formatModeratorSyntheticQa } from "./fam-moderator-synthetic-qa.mjs";
import { scheduledReportMarker } from "./fam-staff-schedule-watchdog.mjs";
import { fetchStaffDeadlines, formatStaffDeadlines, fetchStaffHandoffs } from "./fam-staff-deadlines.mjs";
import { fetchWorkerExecutionHealth, inspectWorkerExecutionHealth } from "./fam-worker-execution-health.mjs";
import { fetchTechnicalObservation, inspectTechnicalHealth, renderTechnicalObservation } from "./fam-technical-health.mjs";
import { observeLegalPublications, recordLegalObservation, publicationIndexUrl, recoverLegalObservations, listLegalObservationDates, legalDiagnosticLabel } from "./fam-legal-publication-monitor.mjs";
import { syncOwnerPrEvidence } from "./fam-owner-pr-sync.mjs";
import { fetchStaffWorkflowHealth, renderStaffWorkflowHealth, staffWorkflowWarnings } from "./fam-staff-workflow-health.mjs";
import { bridgeRequest } from "./fam-agent-bridge.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildDevelopmentAdvisor, renderDevelopmentAdvisor } from "./fam-development-advisor.mjs";
import { buildIntegrationPlan, formatIntegrationPlan, isProtectedPath } from "./fam-integration-coordinator.mjs";
import { rehearseIntegrationPairs } from "./fam-integration-rehearsal.mjs";
import { enqueueInspectorTask, reserveInspectorDispatch, reserveOwnerDispatch, fetchModerationSummary, fetchDevelopmentAdvisorSnapshots, collectQueueEvidence, mapInspectorWarning } from "./fam-governance-bridge.mjs";

// Prefer safety-critical queue recovery to repeated symptoms of the same failure.
const INSPECTOR_PRIORITY = Object.freeze([
  "worker_expired_lease", "worker_queue_failure", "technical_health_failure", "qwen_stuck_run",
  "qwen_repeated_failure", "ci_workflow_failure",
]);

export function selectInspectorSignals(warnings, runId) {
  if (!Array.isArray(warnings) || !/^[1-9][0-9]{0,19}$/.test(String(runId || ""))) return [];
  const byCode = new Map();
  for (const warning of warnings) {
    const signal = mapInspectorWarning(warning);
    if (!signal || !INSPECTOR_PRIORITY.includes(signal.signal_code)) continue;
    const source = typeof warning.source_event_id === "string" && /^ci:[1-9][0-9]{0,19}:[1-9][0-9]{0,3}$/.test(warning.source_event_id)
      ? warning.source_event_id : null;
    const candidate = { ...signal, source };
    const previous = byCode.get(signal.signal_code);
    if (!previous || signal.occurrences > previous.occurrences ||
        (signal.occurrences === previous.occurrences && (source || "") > (previous.source || ""))) {
      byCode.set(signal.signal_code, candidate);
    }
  }
  return INSPECTOR_PRIORITY.filter((code) => byCode.has(code)).map((code) => ({
    signal_code: code, occurrences: byCode.get(code).occurrences,
    event_id: byCode.get(code).source || "github:" + runId + ":" + code,
  }));
}

// Keep uncertain network outcomes visible without losing the daily report.
// Reservations are consumed before dispatch and bounded atomically in SQL.
export async function coordinateInspector({
  signal = null, signals = null, scheduled = false, bridgeUrl, bridgeToken, dispatch,
  enqueue = enqueueInspectorTask, reserve = reserveInspectorDispatch,
} = {}) {
  if (!bridgeUrl || !bridgeToken) return "защищённый мост не настроен";
  const candidates = Array.isArray(signals) ? signals.slice(0, INSPECTOR_PRIORITY.length) : signal ? [signal] : [];
  if (!candidates.length && !scheduled) return "нет сигнала для запуска";
  const outcomes = [];
  for (const candidate of candidates) {
    try {
      const result = await enqueue({
        url: bridgeUrl, token: bridgeToken, signalCode: candidate.signal_code,
        eventId: candidate.event_id, occurrences: candidate.occurrences,
      });
      if (typeof result?.task_created !== "boolean" ||
          typeof result.reason !== "string" || !/^[a-z_]{1,48}$/.test(result.reason)) {
        return "результат постановки не подтверждён; повтор в этом запуске запрещён";
      }
      if (result.task_created) {
        outcomes.push("задание создано");
        break;
      }
      outcomes.push("новое задание не создано");
      // A cooldown on one signal must not starve other confirmed signals.
      // An active task blocks all candidates, and an unknown outcome is never retried.
      if (!["duplicate_event", "signal_cooldown"].includes(result.reason)) break;
    } catch {
      return "результат постановки не подтверждён; повтор в этом запуске запрещён";
    }
  }
  let reserved;
  try {
    reserved = await reserve({ url: bridgeUrl, token: bridgeToken });
  } catch {
    return [...outcomes, "резервация запуска не подтверждена"].join("; ");
  }
  if (reserved !== true) return [...outcomes, "запуск не зарезервирован"].join("; ");
  try {
    await dispatch();
    outcomes.push("Qwen workflow запущен по ограниченной резервации");
  } catch {
    outcomes.push("запуск Qwen не подтверждён; немедленный повтор запрещён");
  }
  return outcomes.join("; ");
}

// A reservation is consumed even if GitHub's response is uncertain.
export async function coordinateOwnerDispatch({ bridgeUrl, bridgeToken, dispatch, reserve = reserveOwnerDispatch } = {}) {
  if (!bridgeUrl || !bridgeToken) return "защищённый мост не настроен";
  try {
    if (await reserve({ url: bridgeUrl, token: bridgeToken }) !== true) return "запуск не зарезервирован";
  } catch {
    return "резервация не подтверждена; повтор запрещён";
  }
  try {
    await dispatch();
    return "Qwen запущен по ограниченной резервации";
  } catch {
    return "запуск не подтверждён; немедленный повтор запрещён";
  }
}

// Owner assignments take priority on ordinary cycles. A reservation with an
// uncertain outcome must also suppress a second dispatch in the same cycle.
// Explicit synthetic tests remain isolated from owner dispatch.
export async function coordinateStaffDispatch({
  bridgeUrl, bridgeToken, signals = [], scheduled = false, ownerEnabled = false,
  synthetic = false, automaticQwenApproved = false, dispatch, reserveOwner = reserveOwnerDispatch,
  reserveInspector = reserveInspectorDispatch, enqueue = enqueueInspectorTask,
} = {}) {
  // No queue reservation or model dispatch without a separate owner opt-in.
  if (automaticQwenApproved !== true) {
    return { owner: "автозапуск Qwen не согласован", inspector: "автозапуск Qwen не согласован" };
  }
  let ownerReservation = "unavailable";
  let owner = "плановый запуск не выполнялся";
  if (ownerEnabled && !synthetic) {
    owner = await coordinateOwnerDispatch({
      bridgeUrl, bridgeToken, dispatch,
      reserve: async (config) => {
        ownerReservation = "uncertain";
        const reserved = await reserveOwner(config);
        ownerReservation = reserved === true ? "reserved" : reserved === false ? "unavailable" : "uncertain";
        return reserved === true;
      },
    });
  }
  const inspector = await coordinateInspector({
    bridgeUrl, bridgeToken, signals, scheduled, dispatch, enqueue,
    reserve: async (config) => ownerReservation === "unavailable" ? reserveInspector(config) : false,
  });
  return { owner, inspector };
}

export const REPORT_MARKER = "<!-- fam-governance-control-tower-v1 -->";
const DAY = 86_400_000;
const MAX_PRS = 25;
const MAX_CONFLICT_PRS = 200;
const ISSUE_PAGE_SIZE = 100;
const MAX_ISSUE_PAGES = 10;
const CORE_WORKFLOW = "fam-codex-developer.yml";
const CODER_JOB = "Локальная модель готовит исправление";

// Fetch only the job metadata needed for the latest bounded sample. A failed
// request never turns into a successful or empty model run.
export async function fetchQwenRunDetails(runs, token, request = api) {
  if (!Array.isArray(runs)) throw new Error("invalid_qwen_runs");
  const sample = runs.slice(0, 20);
  const details = [];
  let unavailable = 0;
  for (let offset = 0; offset < sample.length; offset += 5) {
    const batch = await Promise.all(sample.slice(offset, offset + 5).map(async run => {
      if (!Number.isSafeInteger(run?.id) || run.id < 1 ||
          !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 || run.run_attempt > 1000) return null;
      try {
        const data = await request("/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs?per_page=100", token);
        if (!Array.isArray(data?.jobs) || !Number.isSafeInteger(data.total_count) ||
            data.total_count !== data.jobs.length || data.jobs.length > 100) return null;
        return { ...run, jobs: data.jobs };
      } catch { return null; }
    }));
    for (const row of batch) {
      if (row) details.push(row);
      else unavailable++;
    }
  }
  return { details, unavailable, sampled: sample.length };
}

export function summarizeQwenRuns(runs = []) {
  const rows = [];
  for (const run of runs) {
    const job = (run.jobs || []).find((item) => item.name === CODER_JOB);
    if (!job) continue;
    const duration = Math.max(0, dateMs(job.completed_at || run.updated_at) - dateMs(job.started_at || run.created_at));
    const modelOutcome = (job.steps || []).find((step) => step.name === "Запустить локальную модель и подготовить patch")?.conclusion;
    // A skipped download can also mean setup failed. Only the successful
    // bridge claim marker proves that the queue was empty.
    const emptyMarkers = (job.steps || []).filter(step => step.name === "Очередь Qwen / no_task" && step.conclusion === "success");
    const noTask = emptyMarkers.length === 1 && (!modelOutcome || modelOutcome === "skipped");
    const outcomeCodes = new Set(["patch_prepared", "no_issue", "blocked", "needs_research", "invalid"]);
    const outcomeSteps = (job.steps || []).filter((step) =>
      step.conclusion === "success" && typeof step.name === "string" && step.name.startsWith("Результат Qwen / "));
    const reportedCode = outcomeSteps.length === 1 ? outcomeSteps[0].name.slice("Результат Qwen / ".length) : "";
    const outcome = modelOutcome === "success" && outcomeCodes.has(reportedCode) ? reportedCode : "unknown";

    const legalMarkers = (job.steps || []).filter((step) => step.conclusion === "success" &&
      ["Юрист / advisory_review_pending", "Юрист / no_trigger_detected_not_legal_approval"].includes(step.name));
    const legalStatus = legalMarkers.length === 1 ? legalMarkers[0].name : null;
    const verifyJobs = (run.jobs || []).filter((item) => item.name === "Независимая проверка без модели и секретов");
    const verifyJob = verifyJobs.length === 1 ? verifyJobs[0] : null;
    const requiredQaSteps = [
      "Проверить базовую ревизию и разрешённые файлы",
      "Выполнить полный набор регрессионных тестов",
      "Проверить синтаксис скриптов локального агента",
      "Проверить синтаксис встроенного JavaScript",
      "Выполнить предложенные регрессионные тесты",
    ];
    // A green job with skipped tests is not independent QA evidence.
    const qaVerified = verifyJob?.conclusion === "success" && Array.isArray(verifyJob.steps) &&
      requiredQaSteps.every(name => {
        const steps = verifyJob.steps.filter(step => step.name === name);
        return steps.length === 1 && steps[0].conclusion === "success";
      });
    const successfulStep = (jobName, stepName) => {
      const jobs = (run.jobs || []).filter(item => item.name === jobName);
      if (jobs.length !== 1 || !Array.isArray(jobs[0].steps)) return false;
      const steps = jobs[0].steps.filter(step => step.name === stepName);
      return steps.length === 1 && steps[0].conclusion === "success";
    };
    const prCreated = outcome === "patch_prepared" && qaVerified &&
      successfulStep("Подготовить PR без публикации", "Создать PR; публикация всегда требует решения владельца");
    const creationMarkers = (run.jobs || []).filter(item => item.name === "Подготовить PR без публикации")
      .flatMap(item => Array.isArray(item.steps) ? item.steps : [])
      .filter(step => step.conclusion === "success" && /^PR \/ создан #[1-9][0-9]{0,7}$/.test(step.name || ""));
    const createdNumber = prCreated && creationMarkers.length === 1
      ? Number(creationMarkers[0].name.match(/#([0-9]+)$/)[1]) : null;
    const prRecorded = prCreated && successfulStep("Записать проверенную ссылку PR",
      "Сверить точную ревизию PR и записать ссылку");
    rows.push({
      status: job.conclusion || job.status || run.conclusion || run.status || "unknown",
      duration_ms: duration,
      no_task: noTask,
      legal_status: legalStatus,
      model_outcome: modelOutcome && modelOutcome !== "skipped" ? modelOutcome : "not_run",
      generated: outcome === "patch_prepared",
      outcome,
      qa_passed: outcome === "patch_prepared" && qaVerified,
      qa_job_failed: verifyJob?.conclusion === "failure",
      // Count the successful creation step, even if a later reporting step
      // fails. A successful job alone is not evidence that a PR was created.
      pr_prepared: prCreated,
      created_number: createdNumber,
      pr_recorded: prRecorded,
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
    failed: count((row) => ["failure", "timed_out", "startup_failure"].includes(row.status)),
    cancelled: count((row) => row.status === "cancelled"),
    model_steps_observed: count((row) => ["success", "failure", "cancelled", "timed_out"].includes(row.model_outcome)),
    model_not_run: count((row) => !row.no_task && row.model_outcome === "not_run"),
    no_task: count((row) => row.no_task),
    legal_pending: count((row) => row.legal_status === "Юрист / advisory_review_pending"),
    legal_no_trigger: count((row) => row.legal_status === "Юрист / no_trigger_detected_not_legal_approval"),
    model_generated: count((row) => row.generated),
    model_no_patch: count((row) => row.outcome === "no_issue"),
    model_blocked: count((row) => row.outcome === "blocked"),
    model_needs_research: count((row) => row.outcome === "needs_research"),
    model_unknown: count((row) => !row.no_task && row.model_outcome !== "not_run" &&
      (row.outcome === "unknown" || row.outcome === "invalid")),
    qa_passed: count((row) => row.qa_passed),
    qa_job_failed: count((row) => row.qa_job_failed),
    pr_created: new Set(rows.map(row => row.created_number).filter(Number.isSafeInteger)).size,
    pr_prepared: count((row) => row.pr_prepared),
    pr_recorded: count((row) => row.pr_recorded),
    estimated_runner_minutes: rows.reduce((sum, row) => sum + row.estimated_runner_minutes, 0),
    p95_duration_minutes: sorted.length ? Math.ceil(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] / 60_000) : 0,
  });
}

const STAFF_ROLES = Object.freeze([
  ["arbiter", "Босс"],
  ["inspector", "Проверяющий"],
  ["legal", "Юрист"],
  ["qwen", "Разработчик (Qwen)"],
  ["qa", "Испытатель (QA)"],
  ["integrator", "Связной"],
  ["recruiter", "Советник"],
  ["moderator", "Надзиратель"],
  ["development_advisor", "Советник по развитию"],
]);

/** Report only evidence connected to this FAM_CURRENT GitHub workflow. */
export function summarizeStaffCoverage({
  warnings = [], disputes = [], proposals = [], pullGovernance = null,
  queueLink = "not_configured", qwenMetrics = null, limited = false,
  deploymentAuditAvailable = false, developmentAdvisor = null, developmentAdvisorLink = "not_configured",
  moderationSummary = null, moderationLink = "not_configured", staffHandoffs = null,
} = {}) {
  const partialSources = limited || queueLink !== "connected" || !deploymentAuditAvailable;
  const make = (key, status, detail) => ({ key, role: STAFF_ROLES.find(([id]) => id === key)?.[1] || key, status, detail });
  const inspector = staffHandoffs?.safety === false
    ? make("inspector", "evidence_found", "в сохранённых проверках прав обнаружен отрицательный результат; требуется проверка")
    : warnings.length
    ? make("inspector", "evidence_found", `обнаружено предупреждений: ${warnings.length}`)
    : partialSources
    ? make("inspector", "no_data", "часть источников не подключена или выборка неполна")
    : make("inspector", "checked_no_signal", "в подключённых источниках сигналов нет");
  const developer = qwenMetrics?.model_steps_observed > 0
    ? make("qwen", "evidence_found", `наблюдались шаги модели: ${qwenMetrics.model_steps_observed}; результат учитывается отдельно`)
    : qwenMetrics && qwenMetrics.model_not_run > 0
    ? make("qwen", "partial", "часть запусков завершилась до шага модели; выполнение модели не подтверждено")
    : qwenMetrics
    ? make("qwen", "checked_no_signal", "в проверенной выборке шаг модели не запускался")
    : make("qwen", "no_data", "статистика запусков недоступна");
  let qa = staffHandoffs?.quality === true && !qwenMetrics?.qa_passed && !qwenMetrics?.qa_job_failed
    ? make("qa", "partial", "проверена структура планов; независимая QA кода этим не подтверждена")
    : qwenMetrics
    ? make("qa", qwenMetrics.qa_passed + (qwenMetrics.qa_job_failed || 0) > 0 ? "evidence_found" : "checked_no_signal",
      `QA успешно: ${qwenMetrics.qa_passed}; ошибка QA job: ${qwenMetrics.qa_job_failed || 0}`)
    : make("qa", "no_data", "статистика независимых QA job недоступна");
  if (staffHandoffs?.development_qa === true) qa = { ...qa, detail: qa.detail + "; проверены рекомендации Советника, QA кода учитывается отдельно" };
  const integrator = Array.isArray(pullGovernance)
    ? make("integrator", partialSources ? "partial" : pullGovernance.length ? "evidence_found" : "checked_no_signal",
      `проверено PR: ${pullGovernance.length}${partialSources ? "; выборка или часть источников неполна" : ""}`)
    : make("integrator", "no_data", "статусы PR и решения владельца недоступны");
  const recruiter = proposals.length
    ? make("recruiter", "evidence_found", `подготовлено предложений: ${proposals.length}`)
    : partialSources
    ? make("recruiter", "no_data", "нельзя оценить потребность в улучшениях: источники неполны")
    : make("recruiter", "checked_no_signal", "в доступной выборке нет сигналов для изменения работы команды");
  const advisor = developmentAdvisorLink !== "connected" || !developmentAdvisor ||
    developmentAdvisor.state === "no_data"
    ? make("development_advisor", "no_data", "свежие агрегаты продукта недоступны или недостаточны")
    : developmentAdvisor.state === "partial_data"
    ? make("development_advisor", "partial", "часть агрегатов скрыта или недоступна")
    : make("development_advisor", developmentAdvisor.proposals.length ? "evidence_found" : "checked_no_signal",
      `предложений по проверяемым гипотезам: ${developmentAdvisor.proposals.length}`);
  const moderator = moderationLink !== "connected" || !moderationSummary || moderationSummary.total_bucket === "suppressed"
    ? make("moderator", "no_data", "агрегаты недоступны или скрыты порогом приватности")
    : moderationSummary.total_bucket === "none"
      ? make("moderator", "checked_no_signal", "в сохранённом семидневном агрегате сигналов нет; полнота источника не доказана")
      : make("moderator", "evidence_found", "доступны обезличенные сигналы для синтетической проверки QA");
  const arbiter = make("arbiter", "report_generated",
    `сводка сформирована; потенциальных конфликтов PR: ${disputes.length}; разрешённые задания передаются через ограниченную очередь, конфликты требуют решения владельца`);
  return Object.freeze([
    arbiter,
    inspector,
    staffHandoffs?.legal === true
      ? make("legal", "evidence_found", "предварительный разбор поручения сохранён; требуется решение человека, правовая проверка источников не подтверждена")
      : qwenMetrics && (qwenMetrics.legal_pending || qwenMetrics.legal_no_trigger)
      ? make("legal", "evidence_found", `предварительных консультаций с рисками: ${qwenMetrics.legal_pending || 0}; без сигнала: ${qwenMetrics.legal_no_trigger || 0}; источники права не проверены`)
      : make("legal", "no_data", "подтверждений предварительной консультации нет; юридический мониторинг не подключён"),
    developer,
    qa,
    integrator,
    recruiter,
    moderator,
    advisor,
  ]);
}

export function summarizeAgentQueue(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row.agent_key !== "string" ||
        !["completed", "failed", "queued", "claimed", "in_progress", "awaiting_approval", "blocked", "cancelled"].includes(row.status)) continue;
    const item = map.get(row.agent_key) || {
      agent: row.agent_key, total: 0, completed: 0, failed: 0,
      blocked: 0, cancelled: 0, active: 0, awaiting_approval: 0,
    };
    const count = row.count;
    if (!Number.isSafeInteger(count) || count < 0 || count > 10_000_000) continue;
    item.total += count;
    if (row.status === "completed") item.completed += count;
    if (row.status === "failed") item.failed += count;
    if (row.status === "blocked") item.blocked += count;
    if (row.status === "cancelled") item.cancelled += count;
    if (row.status === "awaiting_approval") item.awaiting_approval += count;
    if (["queued", "claimed", "in_progress"].includes(row.status)) item.active += count;
    map.set(row.agent_key, item);
  }
  return Object.freeze([...map.values()].map((item) => Object.freeze(item)));
}

const FAILED_CHECK_CONCLUSIONS = new Set(["failure", "cancelled", "timed_out", "startup_failure", "action_required"]);

/** Summarize public PR check status and owner review for the exact current head. */
export function summarizePullRequestGovernance({ pulls = [], checksByPull = {}, statusesByPull = {}, reviewsByPull = {}, ownerCommentsByPull = {}, ownerLogin = "" } = {}) {
  const knownOwner = typeof ownerLogin === "string" &&
    /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(ownerLogin);
  return Object.freeze(pulls.filter((pr) => Number.isSafeInteger(pr?.number) && pr.number > 0).map((pr) => {
    const key = String(pr.number);
    const head = typeof pr.head?.sha === "string" && /^[0-9a-f]{40}$/i.test(pr.head.sha)
      ? pr.head.sha.toLowerCase() : null;
    const author = typeof pr.user?.login === "string" && pr.user.login.trim() === pr.user.login && pr.user.login
      ? pr.user.login.toLowerCase() : null;
    const checkData = checksByPull[key];
    const checkRuns = Array.isArray(checkData?.runs) ? checkData.runs : null;
    const combinedStatus = statusesByPull[key];
    const conclusions = (checkRuns || []).map((run) => String(run.conclusion || "").toLowerCase());
    const failedChecks = conclusions.filter((value) => FAILED_CHECK_CONCLUSIONS.has(value)).length;
    const runningChecks = (checkRuns || []).filter((run) => String(run.status || "").toLowerCase() !== "completed").length;
    const externalState = String(combinedStatus?.state || "").toLowerCase();
    let ciStatus = "unknown";
    if (failedChecks || ["failure", "error"].includes(externalState)) ciStatus = "failed";
    else if (runningChecks || externalState === "pending") ciStatus = "running";
    else if (head && checkRuns && checkRuns.length > 0 && conclusions.includes("success") && conclusions.every((value) => ["success", "skipped", "neutral"].includes(value)) && !checkData?.incomplete) ciStatus = "passed";
    else if (head && checkRuns?.length === 0 && !checkData?.incomplete && externalState === "success" && Number(combinedStatus?.total_count) > 0) ciStatus = "passed";

    let ownerReview = pr.draft === true ? "draft" : "unknown";
    const reviews = reviewsByPull[key];
    const ownerAuthored = knownOwner && author === ownerLogin.toLowerCase();
    const canReview = pr.draft === false && knownOwner && author !== null && head !== null;
    if (canReview && ownerAuthored) {
      const comments = ownerCommentsByPull[key];
      if (comments?.incomplete) {
        ownerReview = "unknown";
      } else if (Array.isArray(comments?.items)) {
        const command = /^FAM-OWNER-(APPROVED|REJECTED)\s+([0-9a-f]{40})$/i;
        const decisions = comments.items
          .filter((comment) => String(comment?.user?.login || "").toLowerCase() === String(ownerLogin).toLowerCase())
          .map((comment) => ({
            match: typeof comment?.body === "string" ? comment.body.trim().match(command) : null,
            at: Date.parse(comment?.updated_at || comment?.created_at || ""),
          }))
          .filter((item) => item.match && Number.isFinite(item.at) && item.match[2].toLowerCase() === String(pr.head?.sha || "").toLowerCase())
          .sort((a, b) => a.at - b.at);
        const latest = decisions.at(-1);
        if (latest?.match?.[1]?.toUpperCase() === "APPROVED") ownerReview = "approved";
        else if (latest?.match?.[1]?.toUpperCase() === "REJECTED") ownerReview = "rejected";
        else ownerReview = "pending";
      }
    } else if (canReview && Array.isArray(reviews?.items)) {
      const ownerReviews = reviews.items.filter((review) => String(review?.user?.login || "").toLowerCase() === ownerLogin.toLowerCase())
        .sort((a, b) => Date.parse(a?.submitted_at || "") - Date.parse(b?.submitted_at || ""));
      const latest = ownerReviews.at(-1);
      if (reviews.incomplete) ownerReview = "unknown";
      else if (typeof latest?.commit_id === "string" && latest.commit_id.toLowerCase() === head && latest.state === "APPROVED") ownerReview = "approved";
      else if (typeof latest?.commit_id === "string" && latest.commit_id.toLowerCase() === head && latest.state === "CHANGES_REQUESTED") ownerReview = "changes_requested";
      else ownerReview = "pending";
    }
    return Object.freeze({ number: pr.number, ci_status: ciStatus, failed_checks: failedChecks, running_checks: runningChecks, owner_review: ownerReview });
  }));
}

export async function fetchPullRequestGovernance(pulls, token, fetchImpl = fetch) {
  const raw = [];
  for (let offset = 0; offset < pulls.length; offset += 5) {
    const batch = await Promise.all(pulls.slice(offset, offset + 5).map(async (pr) => {
      const sha = pr?.head?.sha;
      if (!Number.isSafeInteger(pr?.number) || !/^[0-9a-f]{40}$/i.test(sha || "")) return { pr, checks: null, status: null, reviews: null };
      const [checksResult, statusResult, reviewsResult, commentsResult] = await Promise.allSettled([
        api("/commits/" + sha + "/check-runs?per_page=100", token, {}, fetchImpl),
        api("/commits/" + sha + "/status", token, {}, fetchImpl),
        api("/pulls/" + pr.number + "/reviews?per_page=100", token, {}, fetchImpl),
        String(pr?.user?.login || "").toLowerCase() === String((process.env.GITHUB_REPOSITORY || "").split("/")[0] || "").toLowerCase()
          ? api("/issues/" + pr.number + "/comments?per_page=100", token, {}, fetchImpl)
          : Promise.resolve(null),
      ]);
      const checksBody = checksResult.status === "fulfilled" ? checksResult.value : null;
      const statusBody = statusResult.status === "fulfilled" ? statusResult.value : null;
      const reviewsBody = reviewsResult.status === "fulfilled" ? reviewsResult.value : null;
      const commentsBody = commentsResult.status === "fulfilled" ? commentsResult.value : null;
      return {
        pr,
        checks: Array.isArray(checksBody?.check_runs) ? { runs: checksBody.check_runs, incomplete: Number(checksBody.total_count) > checksBody.check_runs.length } : null,
        status: statusBody && typeof statusBody.state === "string" && Number.isSafeInteger(statusBody.total_count) ? { state: statusBody.state, total_count: statusBody.total_count } : null,
        reviews: Array.isArray(reviewsBody) ? { items: reviewsBody, incomplete: reviewsBody.length >= 100 } : null,
        ownerComments: Array.isArray(commentsBody) ? { items: commentsBody, incomplete: commentsBody.length >= 100 } : null,
      };
    }));
    raw.push(...batch);
  }
  const checksByPull = {}, statusesByPull = {}, reviewsByPull = {}, ownerCommentsByPull = {};
  for (const row of raw) {
    const key = String(row.pr?.number || "");
    if (row.checks) checksByPull[key] = row.checks;
    if (row.status) statusesByPull[key] = row.status;
    if (row.reviews) reviewsByPull[key] = row.reviews;
    if (row.ownerComments) ownerCommentsByPull[key] = row.ownerComments;
  }
  return summarizePullRequestGovernance({ pulls, checksByPull, statusesByPull, reviewsByPull, ownerCommentsByPull, ownerLogin: (process.env.GITHUB_REPOSITORY || "").split("/")[0] });
}

export function inspectPostMerge({ runs = [], deployments = [], now = Date.now() } = {}) {
  const warnings = [];
  // A later successful push resolves an earlier failure of the same workflow.
  // Pending, cancelled and unrelated runs cannot establish recovery.
  const latest = new Map();
  for (const run of runs) {
    const identity = typeof run.path === "string" && run.path
      ? run.path : Number.isSafeInteger(run.workflow_id) ? String(run.workflow_id) : null;
    const created = dateMs(run.created_at);
    if (!identity || run.event !== "push" || run.head_branch !== "main" ||
        run.status !== "completed" || !["success", "failure", "timed_out", "startup_failure"].includes(run.conclusion) ||
        !created || created > now || now - created > 7 * DAY) continue;
    const previous = latest.get(identity);
    if (!previous || created > previous.created ||
        (created === previous.created && Number(run.run_attempt || 1) > previous.attempt)) {
      latest.set(identity, { created, attempt: Number(run.run_attempt || 1), conclusion: run.conclusion });
    } else if (created === previous.created && Number(run.run_attempt || 1) === previous.attempt &&
               run.conclusion !== previous.conclusion) {
      // Conflicting records at the same revision/attempt cannot prove recovery.
      previous.conclusion = "unknown";
    }
  }
  const failed = [...latest.values()].filter(run => ["failure", "timed_out", "startup_failure"].includes(run.conclusion));
  if (failed.length) warnings.push({ code: "postmerge_workflow_failure", severity: "high", count: failed.length, message: "Проверки после объединения PR завершились ошибкой" });
  const ambiguous = [...latest.values()].filter(run => run.conclusion === "unknown").length;
  if (ambiguous) warnings.push({ code: "postmerge_evidence_ambiguous", severity: "medium", count: ambiguous,
    message: "Противоречивые сведения о последних проверках после объединения PR" });
  const badDeployments = deployments.filter((item) => ["error", "failure", "inactive", "in_progress"].includes(item.state));
  if (badDeployments.length) warnings.push({ code: "postmerge_deployment", severity: "high", count: badDeployments.length, message: "Развёртывание после объединения PR требует внимания" });
  return warnings;
}

function dateMs(value) {
  const result = Date.parse(value || "");
  return Number.isFinite(result) ? result : 0;
}

function clean(value, maxLength = 150) {
  return String(value ?? "")
    .replace(/[\r\n\t\u0000-\u001f]/g, " ")
    .replace(/[&<>"'|*_~#\[\]()]/g, (ch) => "&#" + ch.charCodeAt(0) + ";")
    .trim()
    .slice(0, maxLength);
}

function sortedNumbers(numbers) {
  return [...new Set(numbers)].sort((a, b) => a - b);
}

export function findDisputes(pulls = []) {
  const result = [];
  for (let i = 0; i < pulls.length; i++) {
    for (let j = i + 1; j < pulls.length; j++) {
      const a = pulls[i], b = pulls[j];
      if (!Array.isArray(a.files) || !Array.isArray(b.files)) continue;
      // A rename also changes the old path. Keep aliases separate from the
      // canonical file list used by other governance checks.
      const aFiles = Array.isArray(a.conflict_files) ? a.conflict_files : a.files;
      const bFiles = new Set(Array.isArray(b.conflict_files) ? b.conflict_files : b.files);
      const overlap = aFiles.filter((path) =>
        bFiles.has(path) && !path.startsWith("docs/") && path !== "CHANGELOG.md"
      );
      if (!overlap.length) continue;
      result.push({
        prs: sortedNumbers([a.number, b.number]),
        files: overlap.slice(0, 8),
        highRisk: overlap.some(isProtectedPath),
      });
    }
  }
  return result;
}

export function inspectAgents({ pulls = [], coderRuns = [], now = Date.now() } = {}) {
  const warnings = [];
  const active = coderRuns.filter(run => dateMs(run.created_at) > 0 && dateMs(run.created_at) <= now)
    .sort((a, b) => dateMs(b.created_at) - dateMs(a.created_at));
  const recent = active.filter((run) => {
    const age = now - dateMs(run.created_at);
    return dateMs(run.created_at) > 0 && age >= 0 && age <= 7 * DAY;
  });
  // Only consecutive completed failures warrant another repair task. A
  // successful later run resolves the incident even if older runs failed.
  let failures = 0;
  for (const run of recent.filter(run => run.status === "completed")) {
    if (!["failure", "timed_out", "startup_failure"].includes(run.conclusion)) break;
    failures++;
  }
  const overdue = active.filter((run) => {
    if (!["in_progress", "queued"].includes(run.status)) return false;
    const started = dateMs(run.status === "in_progress" ? run.run_started_at || run.created_at : run.created_at);
    // The workflow also has sequential QA and PR jobs after its 180-minute
    // generation job. Do not flag those legitimate runs as stuck.
    const limit = (run.status === "in_progress" ? 275 : 180) * 60 * 1000;
    return started > 0 && now - started > limit;
  });
  if (failures >= 3) {
    warnings.push({
      code: "repeated_failures",
      severity: "high",
      count: failures,
      message: "Локальный Qwen-разработчик: минимум три подряд неуспешных запуска за 7 дней",
    });
  }
  if (overdue.length) {
    warnings.push({
      code: "stuck_runs",
      severity: "high",
      count: overdue.length,
      message: "Локальный Qwen-разработчик: превышен допустимый срок выполнения или ожидания",
    });
  }
  const latest = active[0];
  if (latest && now - dateMs(latest.created_at) > 48 * 60 * 60 * 1000) {
    warnings.push({
      code: "no_recent_run",
      severity: "medium",
      count: 1,
      message: "Нет новых запусков Qwen-разработчика более 48 часов; проверить расписание",
    });
  }
  const stale = pulls.filter((pr) =>
    !pr.draft && now - dateMs(pr.updated_at) > 4 * DAY
  );
  if (stale.length) {
    warnings.push({
      code: "stale_prs",
      severity: "medium",
      count: stale.length,
      prs: stale.slice(0, 10).map((pr) => pr.number),
      message: "Открытые нечерновые PR без обновлений более 4 дней",
    });
  }
  return warnings;
}

// The Advisor recommends improvements to existing roles first. A signal alone
// cannot justify hiring, changing permissions or replacing a model.
export function proposeRecruitment({ disputes = [], warnings = [], qwenMetrics = null, deadlines = null, agentMetrics = null } = {}) {
  const proposals = [];
  const pairs = new Set(disputes.filter(d => Array.isArray(d?.prs) && d.prs.length === 2 &&
    d.prs.every(n => Number.isSafeInteger(n) && n > 0) && d.prs[0] !== d.prs[1])
    .map(d => [...d.prs].sort((a,b) => a-b).join(":")));
  if (pairs.size >= 3) {
    proposals.push({
      key: "integration_workflow",
      role: "Связной",
      reason: "Обнаружено пересечений пар PR: " + pairs.size,
      recommendation: "Сгруппировать связанные PR и предложить порядок проверки относительно актуальной базы.",
      permissions: "Без изменения и объединения PR",
    });
  }
  const failed = warnings.find((w) => w.code === "repeated_failures");
  if (failed && Number.isSafeInteger(failed.count) && failed.count >= 3) {
    proposals.push({
      key: "coder_qa_recovery",
      role: "Разработчик и Испытатель",
      reason: "Повторяются сбои запусков Разработчика",
      recommendation: "Разделить сбои инфраструктуры, модели и QA; после исчерпания попыток подготовить альтернативу для владельца.",
      permissions: "Без доступа к секретам и автоматической смены модели",
    });
  }
  if (Number.isSafeInteger(qwenMetrics?.qa_job_failed) && qwenMetrics.qa_job_failed >= 2) {
    proposals.push({
      key: "qa_feedback",
      role: "Испытатель",
      reason: "Неуспешных независимых QA job: " + qwenMetrics.qa_job_failed,
      recommendation: "Проверить причины отказов и добавить синтетические регрессии перед повтором.",
      permissions: "Без одобрения исправлений",
    });
  }
  if (Array.isArray(deadlines) && deadlines.some(row => row.expired_leases > 0)) {
    proposals.push({
      key: "lease_recovery_review",
      role: "Босс и Проверяющий",
      reason: "В защищённой очереди есть истёкшие аренды",
      recommendation: "Проверить восстановление и лимиты попыток перед перераспределением.",
      permissions: "Без выдачи новых прав и принудительного снятия аренды",
    });
  }
  // Queue totals describe technical categories, not individual employees.
  // A repeated failure signal warrants investigation, never a permission change.
  const categories = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth"]);
  const seen = new Set();
  const candidates = (Array.isArray(agentMetrics) ? agentMetrics : []).filter(row => {
    if (!row || !categories.has(row.agent) || seen.has(row.agent) ||
        ![row.completed, row.failed].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 10_000_000)) return false;
    seen.add(row.agent);
    return row.failed >= 3 && row.failed / (row.completed + row.failed) >= 0.25;
  }).sort((a, b) => b.failed - a.failed || a.agent.localeCompare(b.agent)).slice(0, 3);
  for (const row of candidates) {
    proposals.push({
      key: "queue_quality_" + row.agent,
      role: "Советник",
      reason: "Категория очереди " + row.agent + ": ошибок " + row.failed + ", завершено успешно " + row.completed,
      recommendation: "Проверить причины ошибок и предложить изменение процесса или технологии. Счётчики накопительные и не доказывают вину сотрудника.",
      permissions: "Только рекомендация, без изменения прав и автоматического переназначения",
    });
  }
  return proposals;
}

const MODERATOR_QA_GUIDANCE = Object.freeze({
  targeted_harassment: "Проверить синтетические примеры адресной травли и отличать их от несогласия без личных нападок.",
  hate_or_discrimination: "Проверить синтетические примеры дискриминационного нападения и нейтрального обсуждения темы.",
  threat_or_intimidation: "Проверить синтетические примеры прямых угроз и отличать их от безобидного образного выражения.",
  negative_personal_call: "Проверить границу между критикой действий и оскорблением человека на синтетических примерах.",
  spam_or_repeated_abuse: "Проверить синтетические повторы и убедиться, что обычное повторное сообщение не трактуется как травля.",
  unsafe_image: "Проверить синтетические изображения и безопасные тестовые заглушки для запрещённых визуальных материалов.",
  personal_data_in_image: "Проверить синтетические изображения с тестовыми контактными данными и отсутствие их вывода в отчёт.",
  unclear_safety_signal: "Проверить неоднозначные синтетические примеры и понятную передачу сложных случаев человеку.",
});

export function buildModeratorRecommendations(summary = null) {
  if (!summary || !Array.isArray(summary.categories) ||
      summary.total_bucket === "none" || summary.total_bucket === "suppressed") return [];
  const seen = new Set();
  const recommendations = [];
  for (const item of summary.categories.slice(0, 16)) {
    if (!item || !Object.hasOwn(MODERATOR_QA_GUIDANCE, item.category) ||
        !["medium", "high"].includes(item.severity) ||
        !["5_9", "10_24", "25_plus"].includes(item.count_bucket)) continue;
    const key = item.category + ":" + item.severity;
    if (seen.has(key)) continue;
    seen.add(key);
    recommendations.push(MODERATOR_QA_GUIDANCE[item.category]);
  }
  return recommendations;
}

export function renderModerationStatus(summary = null, link = "not_configured", now = Date.now()) {
  const heading = "## MODERATOR — обезличенные сигналы безопасности";
  if (link !== "connected" || !summary) {
    return [heading, link === "not_configured"
      ? "Источник защищённых агрегатов не настроен; работа Надзирателя не подтверждена."
      : "Источник защищённых агрегатов недоступен или ответ отклонён; результат неизвестен."].join("\n");
  }
  const qa = runModeratorSyntheticQa(summary, now);
  if (qa.state === "stale" || qa.state === "unavailable") {
    return [heading, formatModeratorSyntheticQa(qa),
      "Рекомендации по этому источнику не выдаются."].join("\n");
  }
  const bucketLabel = {
    none: "школ с сигналами за последние 7 дней не обнаружено",
    suppressed: "школ с сигналами меньше пяти; данные скрыты и детализация не оценивается",
    "5_9": "школ с сигналами: 5–9",
    "10_24": "школ с сигналами: 10–24",
    "25_plus": "школ с сигналами: 25 и более",
  }[summary.total_bucket];
  const categories = summary.categories.map((item) =>
    item.category + "/" + item.severity + ": " + item.count_bucket.replace("_", "–")
  );
  const recommendations = buildModeratorRecommendations(summary);
  return [
    heading,
    "Период: 7 дней; только FAM_CURRENT; " + bucketLabel + ".",
    categories.length ? "Категории, отмеченные не менее чем в пяти школах: " + categories.join(", ") + "." :
      "Категории, встречающиеся менее чем в пяти школах, скрыты; выводы по ним не делаются.",
    "Это автоматические сигналы для проверки, не подтверждённые нарушения. FAM_RU не оценён.",
    formatModeratorSyntheticQa(qa),
    recommendations.length
      ? "Рекомендации для Испытателя (QA): " + recommendations.join(" ") + " Только синтетические проверки; без санкций, автоматических задач и изменений production."
      : "Рекомендаций по агрегату нет; скрытые малые группы не интерпретируются.",
  ].join("\n");
}


export function formatDailyReportTiming({ now = Date.now(), scheduled = false, latestReportDate = null, latestGeneratedAt = null } = {}) {
  const date = new Date(now);
  const utcDay = date.toISOString().slice(0, 10);
  const moscowIso = new Date(now + 3 * 60 * 60_000).toISOString();
  const target = Date.parse(moscowIso.slice(0, 10) + "T04:00:00Z");
  const moscow = moscowIso.slice(0, 16).replace("T", " ");
  const delay = Math.floor((now - target) / 60_000);
  const source = typeof latestReportDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(latestReportDate)
    ? latestReportDate : null;
  const generated = typeof latestGeneratedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(latestGeneratedAt)
    ? Date.parse(latestGeneratedAt) : NaN;
  const freshness = !source ? "нет подтверждения" : source > utcDay ? "дата из будущего, нужна проверка" :
    source < utcDay ? "отстаёт от текущей даты UTC" : !Number.isFinite(generated) ? "время формирования не подтверждено" :
    generated > now + 5 * 60_000 ? "время формирования из будущего, нужна проверка" :
    now - generated > 48 * 60 * 60_000 ? "сводка устарела, несмотря на дату" :
    new Date(generated).toISOString().slice(0, 10) !== source ? "дата формирования не совпадает с датой сводки" : "за текущую дату UTC";
  return "## Время доклада\nПодготовлен " + moscow + " МСК. " +
    (scheduled ? (delay >= 0 ? "От целевого времени 07:00 прошло минут: " + delay + "." :
      "Подготовлен до целевого времени 07:00.") : "Запуск вне расписания.") +
    "\nСводка данных продукта: " + freshness + (source ? " (" + source + ")" : "") + ".\n";
}

function executiveStaffSummary(coverage, pulls, { warnings, qwenMetrics, agentMetrics, queueLink }) {
  const statuses = new Map(Array.isArray(coverage) ? coverage
    .filter(item => item && STAFF_ROLES.some(([key]) => key === item.key))
    .map(item => [item.key, item.status]) : []);
  const unconfirmed = STAFF_ROLES.filter(([key]) =>
    !["report_generated", "evidence_found", "checked_no_signal"].includes(statuses.get(key)));
  const pending = Array.isArray(pulls)
    ? pulls.filter(item => item?.owner_review === "pending").length : null;
  const drafts = Array.isArray(pulls)
    ? pulls.filter(item => item?.owner_review === "draft").length : null;
  const unknown = Array.isArray(pulls)
    ? pulls.filter(item => !["pending", "draft", "approved", "changes_requested", "rejected"].includes(item?.owner_review)).length : null;
  const validCount = n => Number.isSafeInteger(n) && n >= 0;
  const completed = queueLink === "connected" && Array.isArray(agentMetrics) &&
    agentMetrics.length && agentMetrics.every(row => validCount(row?.completed))
    ? agentMetrics.reduce((sum, row) => sum + row.completed, 0) : null;
  const qa = qwenMetrics && [qwenMetrics.model_generated, qwenMetrics.qa_passed, qwenMetrics.pr_created].every(validCount)
    ? "По проверенной выборке Qwen — патчей " + qwenMetrics.model_generated +
      ", прошли QA " + qwenMetrics.qa_passed + ", новых подтверждённых PR " + qwenMetrics.pr_created +
      ". Публикация этими числами не подтверждается."
    : "Результаты разработки и QA по выборке Qwen не подтверждены.";
  const priority = { high: 0, medium: 1, low: 2 };
  const urgent = (Array.isArray(warnings) ? warnings : [])
    .filter(w => w && Object.hasOwn(priority, w.severity) && typeof w.message === "string")
    .sort((a,b) => priority[a.severity] - priority[b.severity]).slice(0, 3);
  const decisions = Array.isArray(pulls) ? pulls.filter(item =>
    Number.isSafeInteger(item?.number) && item.number > 0 &&
    ["pending","changes_requested","rejected","unknown"].includes(item.owner_review))
    .slice(0, 5).map(item => "#" + item.number) : [];
  return [
    "## Кратко для владельца",
    completed === null ? "Число завершённых задач очереди не подтверждено."
      : "В доступном снимке очереди завершено задач: " + completed + ". Это не число исправлений сайта.",
    qa,
    ...urgent.map(w => "Требует внимания [" + w.severity + "]: " + clean(w.message, 180) + "."),
    unconfirmed.length
      ? "Частичные или отсутствующие подтверждения ролей: " + unconfirmed.map(([, role]) => role).join(", ") + "."
      : "Для ролей доступны сведения в пределах проверенных источников; это не подтверждает завершение поручений.",
    pending === null ? "Ожидающие решения по PR не проверены."
      : "PR в проверенной выборке — ожидают решения: " + pending +
        "; черновики: " + drafts + "; решение неизвестно: " + unknown + ".",
    ...(decisions.length ? ["PR для проверки владельцем: " + decisions.join(", ") + "."] : []),
    "Подробности и ограничения источников приведены ниже.",
  ];
}

export function makeReport({ disputes = [], warnings = [], proposals = [], integrationPlan = null, pullGovernance = null, queueHealth = null, queueLink = "not_configured", agentMetrics = [], qwenMetrics = null, developmentAdvisor = null, moderationSummary = null, moderationLink = "not_configured", staffCoverage = summarizeStaffCoverage(), count = 0, limited = false, unreviewedPulls = null, now = Date.now() } = {}) {
  const lines = [
    REPORT_MARKER,
    "# FAM — штаб контроля агентов",
    "",
    "Отчёт на " + new Date(now).toISOString().slice(0, 16).replace("T", " ") + " UTC.",
    "Проверено открытых PR: " + count + (limited ? " (достигнут лимит выборки; отчёт неполный)" : "") + ".",
    "",
    ...executiveStaffSummary(staffCoverage, pullGovernance, { warnings, qwenMetrics, agentMetrics, queueLink }),
    "",
    "## ARBITER — конфликты изменений",
  ];
  if (Array.isArray(unreviewedPulls)) {
    const unknown = [...new Set(unreviewedPulls.filter(n => Number.isSafeInteger(n) && n > 0))].sort((a,b) => a-b);
    if (unknown.length) lines.push("Списки файлов не подтверждены у PR: " +
      unknown.slice(0, 20).map(n => "#" + n).join(", ") +
      (unknown.length > 20 ? "; ещё " + (unknown.length - 20) : "") +
      ". Пересечения с ними не проверены.");
  }
  if (!disputes.length) lines.push("Пересечений изменяемых кодовых файлов не обнаружено в проверенной выборке.");
  for (const d of disputes.slice(0, 15)) {
    lines.push("- PR " + d.prs.map((n) => "#" + n).join(" ↔ ") + ": " +
      d.files.map((f) => clean(f, 140)).join(", ") +
      (d.highRisk ? " (защищённая область; высокий риск)" : " (требуется сверка diff)"));
  }
  if (disputes.length > 15) lines.push("- Остальные конфликты: " + (disputes.length - 15) + " (нужна ручная проверка).");
  lines.push("", "## INTEGRATOR — координация пересекающихся PR");
  lines.push(integrationPlan ? formatIntegrationPlan(integrationPlan) :
    "Не запускался: план интеграции отсутствует.");
  lines.push("", "## INTEGRATOR — проверки PR и решение владельца");
  if (!Array.isArray(pullGovernance)) {
    lines.push("Статусы CI и точного одобрения владельца не получены; успешность PR не подтверждена.");
  } else if (!pullGovernance.length) {
    lines.push(limited ? "В проверенной выборке открытых PR нет; полный список не подтверждён." : "Открытых PR нет.");
  } else {
    const totals = { failed: 0, running: 0, passed: 0, unknown: 0, ownerApproved: 0, ownerPending: 0, ownerDraft: 0, ownerChanges: 0, ownerRejected: 0, ownerUnknown: 0 };
    for (const item of pullGovernance) { totals[item.ci_status] = (totals[item.ci_status] || 0) + 1; if (item.owner_review === "approved") totals.ownerApproved += 1; else if (item.owner_review === "pending") totals.ownerPending += 1; else if (item.owner_review === "draft") totals.ownerDraft += 1; else if (item.owner_review === "changes_requested") totals.ownerChanges += 1; else if (item.owner_review === "rejected") totals.ownerRejected += 1; else if (item.owner_review === "unknown") totals.ownerUnknown += 1; }
    lines.push("Проверено PR в выборке: " + pullGovernance.length + (limited ? " (проверены не все открытые PR)" : "") + "; проверки: успешно " + totals.passed + ", ошибка " + totals.failed + ", выполняются " + totals.running + ", неизвестно " + totals.unknown + "; решение владельца: одобрено на текущей ревизии " + totals.ownerApproved + ", ожидают решения " + totals.ownerPending + ", черновики " + totals.ownerDraft + ", запрошены изменения " + totals.ownerChanges + ", отклонены " + totals.ownerRejected + ", не удалось проверить " + totals.ownerUnknown + ".");
    const attention = pullGovernance.filter((item) => ["failed", "running", "unknown"].includes(item.ci_status) || ["pending", "changes_requested", "rejected", "unknown"].includes(item.owner_review)).slice(0, 12);
    for (const item of attention) lines.push("- PR #" + item.number + ": проверки " + clean(item.ci_status) + (item.failed_checks ? " (ошибок: " + item.failed_checks + ")" : "") + "; решение владельца: " + clean(item.owner_review) + ".");
    if (pullGovernance.filter((item) => ["failed", "running", "unknown"].includes(item.ci_status) || ["pending", "changes_requested", "rejected", "unknown"].includes(item.owner_review)).length > 12) lines.push("- Остальные PR требуют просмотра; показаны первые 12.");
    lines.push("Для PR, созданного владельцем, решение учитывается только по точному комментарию FAM-OWNER-APPROVED/REJECTED и текущему head SHA; в остальных случаях — по отзыву владельца на текущую ревизию. Эти статусы не дают права на merge или публикацию.");
  }
  lines.push("", "## INSPECTOR — эффективность и простой");
  if (!warnings.length) lines.push("Подтверждённых технических сигналов в проверенной выборке нет.");
  for (const w of warnings) {
    lines.push("- [" + clean(w.severity) + "] " + clean(w.message) +
      "; случаев: " + w.count +
      (w.prs?.length ? "; PR: " + w.prs.map((n) => "#" + n).join(", ") : ""));
  }
  lines.push("", "## SUPABASE — единая техническая очередь");
  if (queueHealth && queueLink === "connected") {
    lines.push(
      "Связь подтверждена: ожидают " + queueHealth.queued +
      "; захвачены " + queueHealth.claimed +
      "; выполняются " + queueHealth.in_progress +
      "; с ошибками за сутки " + queueHealth.failed_last_24h +
      "; просроченные аренды " + queueHealth.expired_leases +
      "; возраст старейшей ожидающей, минут " + queueHealth.oldest_queued_minutes + "."
    );
  } else if (queueLink === "not_configured") {
    lines.push("Связь Supabase → GitHub не настроена: проверка очереди не выполнялась.");
  } else {
    lines.push("Связь Supabase → GitHub недоступна или ответ отклонён; здоровье очереди не подтверждено.");
  }
  lines.push("В штаб поступают только счётчики задач; тексты, ID и данные учеников не передаются.");
  lines.push("", "## Метрики работы агентов");
  if (!agentMetrics.length) lines.push("Агрегаты заданий недоступны; статистика не считается нулевой.");
  for (const item of agentMetrics) lines.push("- " + clean(item.agent, 50) + ": всего " + item.total + ", завершено задач " + item.completed + ", ошибка " + item.failed + ", заблокировано " + item.blocked + ", отменено " + item.cancelled + ", активно " + item.active + ", ждут решения владельца " + item.awaiting_approval + ".");
  lines.push("Завершение задачи не подтверждает исправление сайта. Генерация, QA и PR учитываются отдельно.");
  lines.push("Показатели выше относятся к техническим категориям очереди Supabase. Они не подтверждают выполнение обязанностей каждого из девяти сотрудников. Отдельные подтверждения передачи результатов показываются при наличии данных.");
  lines.push("", "## Девять утверждённых ролей — доступные подтверждения");
  lines.push("Область отчёта: FAM_CURRENT. Это обзор подключённых источников, а не доказательство, что каждый сотрудник получил отдельное поручение и передал свой структурированный отчёт Боссу.");
  const staffStatuses = {
    report_generated: "сводка сформирована",
    evidence_found: "есть подтверждённые данные",
    checked_no_signal: "проверено, сигналов нет",
    partial: "проверено частично",
    no_data: "нет данных",
  };
  for (const item of Array.isArray(staffCoverage) ? staffCoverage : []) {
    lines.push("- " + clean(item.role, 80) + ": " + (staffStatuses[item.status] || "статус неизвестен") + "; " + clean(item.detail, 180) + ".");
  }
  if (qwenMetrics) {
    lines.push("Другие результаты Qwen: заблокировано " + (qwenMetrics.model_blocked || 0) +
      ", требуется исследование " + (qwenMetrics.model_needs_research || 0) +
      ", код не подтверждён " + (qwenMetrics.model_unknown || 0) +
      ", модель не запущена при неизвестной причине " + (qwenMetrics.model_not_run || 0) +
      ", отменено запусков " + (qwenMetrics.cancelled || 0) + ".");
    lines.push("Qwen за последние запуски: всего " + qwenMetrics.runs + ", успешны " + qwenMetrics.successful + ", с ошибкой " + qwenMetrics.failed + ", без задачи " + qwenMetrics.no_task + ", анализ без patch " + qwenMetrics.model_no_patch + ", patch сгенерирован " + qwenMetrics.model_generated + ", QA job успешно " + qwenMetrics.qa_passed + ", QA job с ошибкой " + (qwenMetrics.qa_job_failed || 0) + ", новых уникальных PR с подтверждением " + qwenMetrics.pr_created + ", PR подготовлен или найден в запусках " + (qwenMetrics.pr_prepared || 0) + ", ссылка проверена и записана " + (qwenMetrics.pr_recorded || 0) + ", примерные runner-минуты " + qwenMetrics.estimated_runner_minutes + ", p95 длительности " + qwenMetrics.p95_duration_minutes + " мин.");
    lines.push("Runner-минуты оценены по длительности шагов последних 20 запусков; это не счёт и не стоимость. Анализ без patch не считается исправлением сайта.");
  } else lines.push("Метрики Actions пока недоступны.");
  lines.push("", renderDevelopmentAdvisor(developmentAdvisor || buildDevelopmentAdvisor([])));
  lines.push("", renderModerationStatus(moderationSummary, moderationLink, now));
  lines.push("", "## Советник — развитие команды");
  if (!proposals.length) lines.push("Подтверждённых сигналов для изменения работы команды в доступной выборке нет.");
  for (const p of proposals) {
    lines.push("- **" + clean(p.role) + "**: " + clean(p.reason, 300) +
      ". Рекомендация: " + clean(p.recommendation || "Требуется ручная оценка", 300) +
      ". Ограничения: " + clean(p.permissions, 250) + ".");
  }
  lines.push("", "## Полномочия и ограничения",
    "- Сигналы основаны на метаданных GitHub, не на частных сообщениях пользователей.",
    "- Пересечение файлов — возможный конфликт, а не доказательство ошибки разработчика.",
    "- Отсутствие задач или ручное ожидание PR не равно бездействию агента.",
    "- Советник предлагает изменения работы команды. Изменять роли, права, модели или расходы без решения владельца запрещено.",
    "- Этот процесс не имеет прав менять код, закрывать PR, выполнять merge или публиковать сайт.",
    "");
  return lines.join("\n");
}

async function api(path, token, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl("https://api.github.com/repos/" + process.env.GITHUB_REPOSITORY + path, {
    ...options,
    signal: AbortSignal.timeout(20_000),
    headers: {
      accept: "application/vnd.github+json",
      authorization: "Bearer " + token,
      "x-github-api-version": "2022-11-28",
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

async function listOpenIssues(token, fetchImpl) {
  const existing = [];
  for (let page = 1; page <= MAX_ISSUE_PAGES; page += 1) {
    const batch = await api(`/issues?state=open&per_page=${ISSUE_PAGE_SIZE}&page=${page}`, token, {}, fetchImpl);
    if (!Array.isArray(batch)) throw new Error("GitHub вернул некорректный список задач.");
    existing.push(...batch);
    if (batch.length < ISSUE_PAGE_SIZE) return existing;
  }
  throw new Error("Список открытых задач превысил безопасный предел поиска отчёта.");
}

// Keep the last confirmed scheduled publication visible across ordinary runs.
export function carryScheduledReportMarker(report, previous, event) {
  if (event === "schedule" || typeof previous !== "string" ||
      /<!-- fam-scheduled-run:/.test(report)) return report;
  const markers = previous.split("\n").filter(line =>
    /^<!-- fam-scheduled-run:[1-9][0-9]{0,15}:[1-9][0-9]{0,5} -->$/.test(line));
  return markers.length === 1 ? report + "\n" + markers[0] + "\n" : report;
}

export async function publishIssue(report, token, fetchImpl = fetch, { carryScheduled = true } = {}) {
  const existing = await listOpenIssues(token, fetchImpl);
  const title = "FAM: контроль конфликтов, работоспособности и найма агентов";
  const owner = (process.env.GITHUB_REPOSITORY || "").split("/")[0].toLowerCase();
  if (!owner) throw new Error("Не указан владелец репозитория отчёта.");
  // An unrelated issue can copy the marker. Only update a report created by
  // the repository owner or GitHub Actions, and never choose between duplicates.
  const matches = existing.filter((issue) =>
    !issue.pull_request && issue.title === title && typeof issue.body === "string" &&
    issue.body.includes(REPORT_MARKER) &&
    [owner, "github-actions[bot]"].includes(String(issue.user?.login || "").toLowerCase()) &&
    Number.isSafeInteger(issue.number) && issue.number > 0
  );
  if (matches.length > 1) throw new Error("Найдено несколько доверенных отчётов; обновление остановлено.");
  const found = matches[0];
  if (found) {
    await api("/issues/" + found.number, token, {
      method: "PATCH",
      body: JSON.stringify({ body: carryScheduled
        ? carryScheduledReportMarker(report, found.body, process.env.GITHUB_EVENT_NAME) : report }),
    }, fetchImpl);
    return "Обновлена задача #" + found.number;
  }
  const created = await api("/issues", token, {
    method: "POST",
    body: JSON.stringify({ title, body: report }),
  }, fetchImpl);
  return "Создана задача #" + created.number;
}

// A failed source must never be treated as an empty list or trigger dispatch.
// GitHub returns at most 100 files per page and 3,000 per PR. A partial
// or moving snapshot must remain unknown, including at the API ceiling.
const MAX_EXTRA_PULL_FILE_REQUESTS = 100;
async function collectPullFiles(pr, request, token, deadline, takeExtra) {
  const files = [], seen = new Set(), previousPaths = new Set();
  for (let page = 1; page <= 30; page++) {
    if (Date.now() >= deadline || (page > 1 && !takeExtra())) return null;
    const suffix = page === 1 ? "" : "&page=" + page;
    const batch = await request("/pulls/" + pr.number + "/files?per_page=100" + suffix, token);
    if (!Array.isArray(batch) || batch.length > 100) return null;
    for (const file of batch) {
      if (typeof file?.filename !== "string" || !file.filename || seen.has(file.filename)) return null;
      if (file.status === "renamed") {
        if (typeof file.previous_filename !== "string" || !file.previous_filename ||
            file.previous_filename === file.filename) return null;
        previousPaths.add(file.previous_filename);
      }
      seen.add(file.filename);
      files.push(file.filename);
    }
    if (batch.length < 100) {
      if (page > 1) {
        const sha = pr.head?.sha;
        if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha) || Date.now() >= deadline || !takeExtra()) return null;
        const current = await request("/pulls/" + pr.number, token);
        if (current?.head?.sha !== sha) return null;
      }
      return { files, conflictFiles: [...new Set([...files, ...previousPaths])] };
    }
  }
  return null;
}

export async function collectRequiredEvidence(request, token) {
  try {
    const prs = [];
    let listTruncated = false;
    for (let page = 1; page <= MAX_CONFLICT_PRS / 100; page++) {
      const suffix = page === 1 ? "" : "&page=" + page;
      const batch = await request("/pulls?state=open&per_page=100" + suffix, token);
      if (!Array.isArray(batch) || batch.length > 100 ||
          batch.some(pr => !Number.isSafeInteger(pr?.number) || pr.number < 1)) throw new Error("invalid_prs");
      prs.push(...batch);
      if (batch.length < 100) break;
      if (page === MAX_CONFLICT_PRS / 100) listTruncated = true;
    }
    if (new Set(prs.map(pr => pr.number)).size !== prs.length) throw new Error("duplicate_prs");
    const selected = prs.slice(0, MAX_PRS);
    // Compare files across the wider set, while keeping expensive per-PR
    // approval and check lookups bounded to the most recent 25.
    const pulls = prs.map(pr => ({ ...pr, files: null }));
    let next = 0;
    const deadline = Date.now() + 60_000;
    let extraRequests = MAX_EXTRA_PULL_FILE_REQUESTS;
    const takeExtra = () => { if (extraRequests <= 0) return false; extraRequests--; return true; };
    await Promise.all(Array.from({ length: Math.min(8, prs.length) }, async () => {
      while (next < prs.length && Date.now() < deadline) {
        const index = next++;
        try {
          const evidence = await collectPullFiles(prs[index], request, token, deadline, takeExtra);
          if (evidence) {
            pulls[index].files = evidence.files;
            pulls[index].conflict_files = evidence.conflictFiles;
          }
        } catch { /* Missing file lists remain explicitly unknown. */ }
      }
    }));
    const workflows = await request("/actions/workflows/" + CORE_WORKFLOW + "/runs?branch=main&per_page=100", token);
    if (!Array.isArray(workflows?.workflow_runs)) throw new Error("invalid_runs");
    return { selected, pulls, workflows, limited: listTruncated || prs.length > selected.length || pulls.some(p => p.files === null) };
  } catch {
    return null;
  }
}

export function incompleteReport(now = Date.now()) {
  return [REPORT_MARKER, "# FAM — штаб контроля агентов", "",
    "Отчёт на " + new Date(now).toISOString().slice(0, 16).replace("T", " ") + " UTC.",
    "Недоступны обязательные данные GitHub о PR или запусках. Состояние команды не подтверждено.",
    "Автоматическая постановка и запуск заданий в этом цикле остановлены. Следующий плановый запуск повторит проверку.",
    "Отсутствие данных не означает отсутствие ошибок.", ""].join("\n");
}

export async function main() {
  const token = process.env.GH_TOKEN;
  if (!token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(process.env.GITHUB_REPOSITORY || "")) {
    throw new Error("Отсутствует токен GitHub Actions или корректное имя репозитория.");
  }
  const evidence = await collectRequiredEvidence(api, token);
  if (!evidence) {
    const report = incompleteReport();
    if (process.env.GITHUB_STEP_SUMMARY) {
      const { appendFile } = await import("node:fs/promises");
      await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
    }
    process.stdout.write(await publishIssue(report, token, fetch, { carryScheduled: false }) + "\n");
    process.exitCode = 1;
    return;
  }
  const { selected, pulls, workflows, limited } = evidence;
  const disputes = findDisputes(pulls);
  // Only trusted main has a token. Candidate objects are never checked out or executed.
  const rehearsals = process.env.GITHUB_REF === "refs/heads/main"
    ? rehearseIntegrationPairs({ pulls, disputes, repository: process.env.GITHUB_REPOSITORY, token }) : [];
  const warnings = inspectAgents({ pulls, coderRuns: workflows.workflow_runs });
  let pullGovernance = null;
  try { pullGovernance = await fetchPullRequestGovernance(selected, token); }
  catch { warnings.push({ code: "pull_status_audit_unavailable", severity: "medium", count: 1, message: "Не удалось проверить точные статусы PR и одобрения владельца" }); }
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
  let legalPublicationReport = "Мониторинг официальных публикаций в этом запуске не выполнялся.";
  if (process.env.GITHUB_EVENT_NAME === "schedule") {
    const recovery = await recoverLegalObservations({
      listRecorded: bridgeUrl && bridgeToken
        ? (from, to) => listLegalObservationDates({ url: bridgeUrl, token: bridgeToken, from, to }) : undefined,
      observe: async ({ now }) => {
        let diagnosticCode;
        const observation = await observeLegalPublications({ now,
          diagnostic: code => { diagnosticCode = code; },
          record: ({ date, ids }) => recordLegalObservation({ url: bridgeUrl, token: bridgeToken, date, ids }),
        });
        return { ...observation, diagnosticCode };
      },
    });
    if (recovery.state === "checked") {
      const details = recovery.results.map(observation => observation.state === "observed"
        ? observation.date + (observation.coverage === "complete_day" ? " — все подтверждённые страницы, документов " : " — первая страница, документов ") + observation.observed_count +
          ", впервые замечено за эту дату " + (observation.new_count ?? "нет исходного снимка") +
          " [Источник](" + publicationIndexUrl(observation.date) + ")"
        : observation.date + " — " + legalDiagnosticLabel(observation.diagnosticCode));
      legalPublicationReport = "Официальные публикации за последние 7 дней. " +
        (details.join("; ") || "Все доступные даты уже записаны") +
        ". Непроверенных дней: " + recovery.remaining + ". Применимость требует проверки Юристом.";
    } else legalPublicationReport = "Архив наблюдений недоступен. Полнота мониторинга не подтверждена.";
  }
  let ownerEvidence = "защищённый мост недоступен";
  const governanceToken = process.env.FAM_AGENT_GOVERNANCE_TOKEN || "";
  if (bridgeUrl && governanceToken) {
    try {
      const result = await syncOwnerPrEvidence({
        bridge: body => bridgeRequest({ url: bridgeUrl, token: governanceToken, body }),
        github: path => api(path, token),
        owner: process.env.GITHUB_REPOSITORY.split("/")[0],
        repository: process.env.GITHUB_REPOSITORY,
      });
      ownerEvidence = "проверено PR " + result.checked + ", обработано подтверждений " + result.recorded +
        ", недоступно " + result.unavailable;
    } catch {
      ownerEvidence = "проверка подтверждений недоступна";
    }
  }
  let staffDeadlineReport = formatStaffDeadlines(null);
  let staffDeadlines = null;
  let staffHandoffs = null;
  if (bridgeUrl && bridgeToken) {
    try {
      staffHandoffs = await fetchStaffHandoffs({ url: bridgeUrl, token: bridgeToken });
      if (staffHandoffs.safety === false) warnings.push({ code: "staff_security_catalog_failed", severity: "high", count: 1,
        message: "В проверках прав штаба обнаружен отрицательный результат. Требуется независимая проверка." });
    }
    catch { /* Missing handoff evidence remains unavailable. */ }
    try {
      staffDeadlines = await fetchStaffDeadlines({ url: bridgeUrl, token: bridgeToken });
      staffDeadlineReport = formatStaffDeadlines(staffDeadlines);
    }
    catch { /* Missing evidence remains explicitly unavailable. */ }
  }
  let queueHealth = null;
  let workerExecutionHealth = null;
  let technicalObservation = null;
  let queueLink = "not_configured";
  let agentMetrics = [];
  let metricsAvailable = false;
  if (bridgeUrl && bridgeToken) {
    try { workerExecutionHealth = await fetchWorkerExecutionHealth({ url: bridgeUrl, token: bridgeToken }); }
    catch { /* Missing worker evidence is reported separately. */ }
    const workerWarning = inspectWorkerExecutionHealth(workerExecutionHealth);
    if (workerWarning) warnings.push(workerWarning);
    try {
      technicalObservation = await fetchTechnicalObservation({ url: bridgeUrl, token: bridgeToken });
      const technicalWarning = inspectTechnicalHealth({ ok: true, health: technicalObservation });
      if (technicalWarning) warnings.push(technicalWarning);
    } catch {
      warnings.push({ code: "technical_health_unavailable", severity: "medium", count: 1,
        message: "Подтверждение технической проверки недоступно." });
    }
    const evidence = await collectQueueEvidence({ url: bridgeUrl, token: bridgeToken });
    queueHealth = evidence.queue;
    queueLink = evidence.queueLink;
    metricsAvailable = Array.isArray(evidence.rows);
    agentMetrics = summarizeAgentQueue(evidence.rows || []);
    warnings.push(...evidence.warnings);
  } else if (bridgeUrl || bridgeToken) {
    queueLink = "incomplete_configuration";
    warnings.push({
      code: "supabase_bridge_incomplete",
      severity: "medium",
      count: 1,
      message: "Не полностью настроено подключение штаба к защищённой очереди Supabase",
    });
  }
  let moderationSummary = null;
  let moderationLink = "not_configured";
  if (bridgeUrl && bridgeToken) {
    try {
      moderationSummary = await fetchModerationSummary({ url: bridgeUrl, token: bridgeToken });
      moderationLink = "connected";
    } catch {
      moderationLink = "unavailable";
      warnings.push({ code: "moderation_summary_unavailable", severity: "medium", count: 1,
        message: "Защищённые агрегаты Надзирателя недоступны" });
    }
  }
  let developmentAdvisor = null;
  let developmentAdvisorLink = "not_configured";
  if (bridgeUrl && bridgeToken) {
    try {
      developmentAdvisor = buildDevelopmentAdvisor(await fetchDevelopmentAdvisorSnapshots({ url: bridgeUrl, token: bridgeToken }));
      developmentAdvisorLink = "connected";
    } catch {
      developmentAdvisorLink = "unavailable";
      warnings.push({ code: "development_advisor_unavailable", severity: "medium", count: 1,
        message: "Защищённые агрегаты Советника по развитию недоступны" });
    }
  }
  const staffWorkflowHealth = await fetchStaffWorkflowHealth(path => api(path, token), process.env.GITHUB_REPOSITORY);
  warnings.push(...staffWorkflowWarnings(staffWorkflowHealth));
  let inspectorOutcome = "Результат автоматической постановки";
  const syntheticSignal = process.env.GITHUB_EVENT_NAME === "workflow_dispatch"
    ? (process.env.FAM_INSPECTOR_SYNTHETIC_SIGNAL || "none") : "none";
  if (!new Set(["none", "synthetic_ci_workflow_failure", "synthetic_qwen_runtime_smoke"]).has(syntheticSignal)) {
    throw new Error("Недопустимый код синтетического сигнала INSPECTOR.");
  }
  let selectedSignals = [];
  if (syntheticSignal === "synthetic_ci_workflow_failure" || syntheticSignal === "synthetic_qwen_runtime_smoke") {
    selectedSignals = [{
      signal_code: "synthetic_ci_workflow_failure",
      occurrences: 1,
      event_id: (syntheticSignal === "synthetic_qwen_runtime_smoke" ? "runtime_smoke:" : "synthetic:") + (process.env.GITHUB_RUN_ID || "missing"),
    }];
    inspectorOutcome = "Синтетическое испытание INSPECTOR: CI-сигнал тестовый, ошибка сайта не создавалась.";
  } else if (bridgeUrl && bridgeToken) {
    selectedSignals = selectInspectorSignals(warnings, process.env.GITHUB_RUN_ID);
  }
  const dispatchResult = await coordinateStaffDispatch({
    automaticQwenApproved: process.env.FAM_QWEN_AUTONOMY_APPROVED === "true",
    signals: selectedSignals, scheduled: process.env.GITHUB_EVENT_NAME === "schedule",
    ownerEnabled: ["schedule", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME),
    synthetic: syntheticSignal !== "none", bridgeUrl, bridgeToken,
    dispatch: async () => api("/actions/workflows/fam-codex-developer.yml/dispatches", token, {
      method: "POST", body: JSON.stringify({ ref: "main" }),
    }),
  });
  inspectorOutcome += "; " + dispatchResult.inspector;
  const ownerDispatchResult = dispatchResult.owner;
  const qwenEvidence = await fetchQwenRunDetails(workflows.workflow_runs, token);
  if (qwenEvidence.unavailable) warnings.push({ code: "qwen_job_evidence_unavailable", severity: "medium",
    count: qwenEvidence.unavailable, message: "Часть данных о шагах Qwen недоступна; метрики неполны." });
  const qwenMetrics = qwenEvidence.sampled && !qwenEvidence.details.length
    ? null : summarizeQwenRuns(qwenEvidence.details);
  const proposals = proposeRecruitment({ disputes, warnings, qwenMetrics, deadlines: staffDeadlines,
    agentMetrics: metricsAvailable ? agentMetrics : null });
  const integrationPlan = buildIntegrationPlan({
    pulls, disputes, rehearsals,
    limited,
  });
  const staffCoverage = summarizeStaffCoverage({
    warnings, disputes, proposals, pullGovernance, queueLink, qwenMetrics,
    limited,
    deploymentAuditAvailable, developmentAdvisor, developmentAdvisorLink, moderationSummary, moderationLink, staffHandoffs,
  });
  let report = makeReport({
    disputes, warnings, proposals, integrationPlan, pullGovernance, queueHealth, queueLink, agentMetrics,
    qwenMetrics, developmentAdvisor, moderationSummary, moderationLink, staffCoverage, count: pulls.filter(p => p.files !== null).length,
    limited, unreviewedPulls: pulls.filter(p => p.files === null).map(p => p.number),
  }) + "\n" + formatDailyReportTiming({ scheduled: process.env.GITHUB_EVENT_NAME === "schedule",
    latestReportDate: developmentAdvisor?.latest_report_date, latestGeneratedAt: developmentAdvisor?.latest_generated_at }) +
    "\n## Последние запуски штаба\n" + renderStaffWorkflowHealth(staffWorkflowHealth, qwenEvidence.details) +
    "\nСостояние workflow не подтверждает выполнение поручения или исправление.\n" +
    "\n## Фактический запуск работника\n" +
    (workerExecutionHealth ? "Состояние: " + workerExecutionHealth.state +
      "; последовательных частичных сбоев: " + workerExecutionHealth.consecutive_failures +
      "; сбой за 24 часа: " + (workerExecutionHealth.recent_failure ? "да" : "нет") : "Данные недоступны.") +
    "\n" + renderTechnicalObservation(technicalObservation) + "\n## Передача результатов Боссу за 7 дней\n" +
    (staffHandoffs ? [["orchestrator","Босс"],["safety","Проверка безопасности"],["legal","Предварительный разбор Юриста"],["growth","Советник по развитию"],
      ["technical","Технические наблюдения, без подтверждения запуска Qwen"],["quality","Проверка структуры планов, без QA кода"],
      ["development_qa","Проверка рекомендаций Советника, без QA кода"]]
      .map(([key, label]) => "- " + label + " — " + (key === "safety" && staffHandoffs[key] === false
        ? "обнаружен отрицательный результат проверки прав" : staffHandoffs[key] ? "результаты сохранены" : "недостаточно данных для открытой сводки")).join("\n") : "Данные недоступны.") +
    "\n## Сроки сотрудников\n" + staffDeadlineReport + "\n## Мониторинг Юриста\n" + legalPublicationReport + "\n## INSPECTOR → Qwen\n" + inspectorOutcome + "\n## Поручения владельца → Qwen\n" + ownerDispatchResult + "\n## Подтверждения PR владельца\n" + ownerEvidence + "\n";
  const scheduleMarker = scheduledReportMarker(process.env.GITHUB_EVENT_NAME,
    process.env.GITHUB_RUN_ID, process.env.GITHUB_RUN_ATTEMPT);
  if (scheduleMarker) report += scheduleMarker + "\n";
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(process.env.GITHUB_STEP_SUMMARY, report + "\n");
  }
  process.stdout.write("FAM governance: конфликтов " + disputes.length +
    ", предупреждений " + warnings.length + ", предложений " + proposals.length + "\n");
  // The Boss keeps one persistent daily report even on quiet days.
  process.stdout.write(await publishIssue(report, token) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write("FAM governance: " + err.message + "\n");
    process.exitCode = 1;
  });
}
