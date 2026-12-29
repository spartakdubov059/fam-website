import { classifyRecurringStep } from "./fam-inspector-workflow-failure.mjs";
// Read-only evidence for the Boss. A missing or ambiguous run is never healthy.
const WORKFLOWS = Object.freeze([
  ["governance", "fam-agent-governance.yml", "FAM agent governance"],
  ["coder", "fam-codex-developer.yml", "FAM local AI developer"],
  ["integration", "fam-owner-staff-integration.yml", "FAM owner staff integration"],
  ["moderation", "moderation-regression.yml", "Moderation regression tests"],
  ["watchdog", "fam-staff-schedule-watchdog.yml", "FAM staff schedule watchdog"],
]);
const FAILURES = new Set(["failure", "timed_out", "startup_failure"]);
// Governance and coder have schedules. Allow for GitHub scheduling delays.
const SCHEDULED_ROLES = new Set(["governance", "coder", "watchdog"]);
const MAX_SCHEDULE_AGE_MS = 48 * 60 * 60 * 1000;
export function staffRunFreshness(run, role, now = Date.now()) {
  const created = typeof run?.created_at === "string" ? Date.parse(run.created_at) : NaN;
  if (!Number.isFinite(created) || !Number.isFinite(now) || created > now) return "unknown";
  if (!SCHEDULED_ROLES.has(role)) return "not_scheduled";
  return now - created > MAX_SCHEDULE_AGE_MS ? "stale" : "recent";
}
function latestStaffRun(body, repository, expectedName, events = ["push", "schedule"]) {
  if (!Array.isArray(body?.workflow_runs) || body.workflow_runs.length > 20) return null;
  const runs = body.workflow_runs.filter(run => run?.name === expectedName &&
    run.head_branch === "main" && run.head_repository?.full_name === repository &&
    events.includes(run.event));
  if (runs.some(run => !Number.isSafeInteger(run.id) || run.id < 1 ||
      !Number.isSafeInteger(run.run_number) || run.run_number < 1 ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1)) return null;
  runs.sort((a,b) => b.run_number-a.run_number || b.run_attempt-a.run_attempt);
  const latest = runs[0];
  if (!latest || runs.some(run => run !== latest && run.run_number === latest.run_number &&
      run.run_attempt === latest.run_attempt && run.id !== latest.id)) return null;
  return latest;
}
export function summarizeStaffWorkflowRuns(body, repository, expectedName) {
  const latest = latestStaffRun(body, repository, expectedName);
  if (!latest) return "unavailable";
  if (["queued", "in_progress", "waiting", "pending", "requested"].includes(latest.status)) return "running";
  if (latest.status !== "completed") return "unavailable";
  if (FAILURES.has(latest.conclusion)) return "failed";
  if (latest.conclusion === "success") return "success";
  return "unavailable";
}
export async function fetchStaffWorkflowHealth(request, repository) {
  const parts = typeof repository === "string" ? repository.split("/") : [];
  if (parts.length !== 2 || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(parts[0]) ||
      !/^[A-Za-z0-9_.-]+$/.test(parts[1]) || [".",".."].includes(parts[1]))
    throw new Error("invalid_repository");
  return Promise.all(WORKFLOWS.map(async ([role, workflow, name]) => {
    try {
      const body = await request("/actions/workflows/" + workflow + "/runs?branch=main&per_page=20");
      const latest = latestStaffRun(body, repository, name);
      const state = summarizeStaffWorkflowRuns(body, repository, name);
      let recurrence = "unknown";
      if (state === "failed" && Number.isSafeInteger(latest?.workflow_id)) {
        const earlier = body.workflow_runs.filter(r => r?.workflow_id === latest.workflow_id &&
          r.head_branch === "main" && r.head_repository?.full_name === repository &&
          ["push", "schedule"].includes(r.event) && r.status === "completed" &&
          Number.isSafeInteger(r.run_number) && r.run_number < latest.run_number)
          .sort((a,b) => b.run_number-a.run_number || b.run_attempt-a.run_attempt);
        const success = earlier.find(r => r.conclusion === "success");
        const prior = success && earlier.find(r => r.run_number < success.run_number && FAILURES.has(r.conclusion));
        if (prior && Number.isSafeInteger(prior.id) && prior.id > 0 &&
            Number.isSafeInteger(prior.run_attempt) && prior.run_attempt > 0) {
          try {
            const jobs = await Promise.all([latest, prior].map(r =>
              request("/actions/runs/" + r.id + "/attempts/" + r.run_attempt + "/jobs?per_page=100")));
            recurrence = classifyRecurringStep({ run: latest, history: body.workflow_runs,
              currentJobs: jobs[0]?.jobs, previousJobs: jobs[1]?.jobs, repository });
          } catch { /* Missing job evidence cannot establish recurrence. */ }
        }
      }
      // A recent push does not establish that the schedule is running.
      let scheduled = SCHEDULED_ROLES.has(role) ? latestStaffRun(body, repository, name, ["schedule"]) : null;
      if (SCHEDULED_ROLES.has(role) && !scheduled) {
        // Pushes may fill the first page. Query the schedule separately.
        try {
          const scheduleBody = await request("/actions/workflows/" + workflow + "/runs?branch=main&event=schedule&per_page=20");
          scheduled = latestStaffRun(scheduleBody, repository, name, ["schedule"]);
        } catch { /* Missing schedule evidence remains unknown. */ }
      }
      return { role, state, recurrence, freshness: SCHEDULED_ROLES.has(role)
        ? staffRunFreshness(scheduled, role) : "not_scheduled",
        schedule_state: SCHEDULED_ROLES.has(role)
          ? summarizeStaffWorkflowRuns({workflow_runs: scheduled ? [scheduled] : []}, repository, name) : null,
        schedule_run_id: scheduled?.id ?? null, schedule_attempt: scheduled?.run_attempt ?? null,
        run_id: latest?.id ?? null, run_attempt: latest?.run_attempt ?? null };
    } catch { return { role, state: "unavailable" }; }
  }));
}
export function renderStaffWorkflowHealth(rows, qwenRuns = []) {
  const labels = { governance: "Штаб", coder: "Процесс Разработчика", integration: "Связной", moderation: "Надзиратель", watchdog: "Контроль расписания Босса" };
  const states = { success: "последний запуск успешен", failed: "последний запуск завершился ошибкой",
    running: "запуск ещё идёт", unavailable: "нет подтверждения" };
  return rows.map(({role,state,run_id,run_attempt,recurrence,freshness,schedule_state}) => {
    let line = "- " + labels[role] + " — " + states[state];
    if (freshness === "stale") line += "; запуск старше 48 часов, текущее выполнение не подтверждено";
    else if (SCHEDULED_ROLES.has(role) && freshness === "unknown") line += "; время запуска не подтверждено";
    if (schedule_state === "failed") line += "; последний плановый запуск завершился ошибкой";
    else if (schedule_state === "running") line += "; плановый запуск ещё идёт";
    if (state === "failed" && recurrence === "same_step_after_success")
      line += "; тот же шаг снова упал после успешного запуска, причина не установлена";
    if (role === "coder") {
      const matches = Array.isArray(qwenRuns) ? qwenRuns.filter(run => run.id === run_id && Number.isSafeInteger(run_attempt) && run_attempt > 0 && run.run_attempt === run_attempt) : [];
      const jobs = matches.length === 1 ? (matches[0].jobs || []).filter(job =>
        job.name === "Локальная модель готовит исправление") : [];
      const steps = jobs.length === 1 ? (jobs[0].steps || []).filter(step =>
        step.name === "Запустить локальную модель и подготовить patch") : [];
      const outcome = steps.length === 1 ? steps[0].conclusion : null;
      const label = { success: "шаг модели выполнен", skipped: "шаг модели пропущен",
        failure: "шаг модели завершился ошибкой", cancelled: "шаг модели отменён" }[outcome] || "шаг модели не подтверждён";
      line += "; " + label;
    }
    return line;
  }).join("\n");
}

// Only verified terminal failures from the trusted main workflow feed the
// Inspector. A missing source or running job is never a confirmed failure.
export function staffWorkflowWarnings(rows) {
  const roles = new Set(WORKFLOWS.map(([role]) => role));
  if (!Array.isArray(rows) || rows.length > roles.size) return [];
  const seen = new Set(), warnings = [];
  for (const row of rows) {
    if (!roles.has(row?.role)) continue;
    // The dedicated failure observer reports this signal without dispatching Qwen.
    if (row.role === "watchdog") continue;
    const observations = [[row.state,row.run_id,row.run_attempt]];
    if (row.freshness === "recent")
      observations.push([row.schedule_state,row.schedule_run_id,row.schedule_attempt]);
    for (const [state,id,attempt] of observations) {
      if (state !== "failed" || !Number.isSafeInteger(id) || id < 1 ||
          !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 1000) continue;
      const event = "ci:" + id + ":" + attempt;
      if (seen.has(event)) continue;
      seen.add(event);
      warnings.push({ code: "staff_workflow_failure", severity: "high", count: 1,
        source_event_id: event, message: "Подтверждён сбой CI штаба: " + row.role + "; запуск " + id + "." +
          (id === row.run_id && row.recurrence === "same_step_after_success"
            ? " Повторился сбой того же шага после успеха." : "") });
    }
  }
  return warnings;
}
