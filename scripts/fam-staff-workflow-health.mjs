import { classifyRecurringStep } from "./fam-inspector-workflow-failure.mjs";
// Read-only evidence for the Boss. A missing or ambiguous run is never healthy.
const WORKFLOWS = Object.freeze([
  ["governance", "fam-agent-governance.yml", "FAM agent governance"],
  ["coder", "fam-codex-developer.yml", "FAM local AI developer"],
  ["integration", "fam-owner-staff-integration.yml", "FAM owner staff integration"],
  ["moderation", "moderation-regression.yml", "Moderation regression tests"],
]);
const FAILURES = new Set(["failure", "timed_out", "startup_failure"]);
function latestStaffRun(body, repository, expectedName) {
  if (!Array.isArray(body?.workflow_runs) || body.workflow_runs.length > 20) return null;
  const runs = body.workflow_runs.filter(run => run?.name === expectedName &&
    run.head_branch === "main" && run.head_repository?.full_name === repository &&
    ["push", "schedule"].includes(run.event));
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
      return { role, state, recurrence, run_id: latest?.id ?? null, run_attempt: latest?.run_attempt ?? null };
    } catch { return { role, state: "unavailable" }; }
  }));
}
export function renderStaffWorkflowHealth(rows, qwenRuns = []) {
  const labels = { governance: "Штаб", coder: "Процесс Разработчика", integration: "Связной", moderation: "Надзиратель" };
  const states = { success: "последний запуск успешен", failed: "последний запуск завершился ошибкой",
    running: "запуск ещё идёт", unavailable: "нет подтверждения" };
  return rows.map(({role,state,run_id,recurrence}) => {
    let line = "- " + labels[role] + " — " + states[state];
    if (state === "failed" && recurrence === "same_step_after_success")
      line += "; тот же шаг снова упал после успешного запуска, причина не установлена";
    if (role === "coder") {
      const matches = Array.isArray(qwenRuns) ? qwenRuns.filter(run => run.id === run_id) : [];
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
  return rows.filter(row => row?.state === "failed" && roles.has(row.role) &&
    Number.isSafeInteger(row.run_id) && row.run_id > 0 &&
    Number.isSafeInteger(row.run_attempt) && row.run_attempt > 0 && row.run_attempt <= 1000)
    .map(row => ({ code: "staff_workflow_failure", severity: "high", count: 1,
      source_event_id: "ci:" + row.run_id + ":" + row.run_attempt,
      message: "Подтверждён сбой CI штаба: " + row.role + "; запуск " + row.run_id + "." +
        (row.recurrence === "same_step_after_success" ? " Повторился сбой того же шага после успеха." : "") }));
}
