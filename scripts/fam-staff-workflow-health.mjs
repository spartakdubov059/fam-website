// Read-only evidence for the Boss. A missing or ambiguous run is never healthy.
const WORKFLOWS = Object.freeze([
  ["governance", "fam-agent-governance.yml", "FAM agent governance"],
  ["coder", "fam-codex-developer.yml", "FAM local AI developer"],
  ["integration", "fam-owner-staff-integration.yml", "FAM owner staff integration"],
  ["moderation", "moderation-regression.yml", "Moderation regression tests"],
]);
const FAILURES = new Set(["failure", "timed_out", "startup_failure"]);
export function summarizeStaffWorkflowRuns(body, repository, expectedName) {
  if (!Array.isArray(body?.workflow_runs) || body.workflow_runs.length > 20) return "unavailable";
  const runs = body.workflow_runs.filter(run => run?.name === expectedName &&
    run.head_branch === "main" && run.head_repository?.full_name === repository &&
    ["push", "schedule"].includes(run.event));
  if (runs.some(run => !Number.isSafeInteger(run.id) || run.id < 1 ||
      !Number.isSafeInteger(run.run_number) || run.run_number < 1 ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1)) return "unavailable";
  runs.sort((a,b) => b.run_number-a.run_number || b.run_attempt-a.run_attempt);
  const latest = runs[0];
  if (!latest || runs.some(run => run !== latest && run.run_number === latest.run_number &&
      run.run_attempt === latest.run_attempt && run.id !== latest.id)) return "unavailable";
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
      return { role, state: summarizeStaffWorkflowRuns(body, repository, name) };
    } catch { return { role, state: "unavailable" }; }
  }));
}
export function renderStaffWorkflowHealth(rows) {
  const labels = { governance: "Штаб", coder: "Разработчик", integration: "Связной", moderation: "Надзиратель" };
  const states = { success: "последний запуск успешен", failed: "последний запуск завершился ошибкой",
    running: "запуск ещё идёт", unavailable: "нет подтверждения" };
  return rows.map(({role,state}) => "- " + labels[role] + " — " + states[state]).join("\n");
}
