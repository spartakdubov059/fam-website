import { readFile, appendFile } from "node:fs/promises";
import { enqueueInspectorTask, reserveInspectorDispatch } from "./fam-governance-bridge.mjs";

const WATCHED_WORKFLOWS = new Set([
  "FAM agent governance",
  "FAM local AI developer",
  "FAM owner staff integration",
  "Moderation regression tests",
]);
const ACTIONABLE_FAILURES = new Set(["failure", "timed_out", "startup_failure"]);
const ALLOWED_SOURCE_EVENTS = new Set(["push", "schedule"]);

function safeRepository(repository) {
  return typeof repository === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository);
}

export function readConfirmedFailure(event, repository) {
  const run = event?.workflow_run;
  if (
    event?.action !== "completed" ||
    !run ||
    run.status !== "completed" ||
    !ACTIONABLE_FAILURES.has(run.conclusion) ||
    !ALLOWED_SOURCE_EVENTS.has(run.event) ||
    run.head_branch !== "main" ||
    run.head_repository?.full_name !== repository ||
    !safeRepository(repository) ||
    !WATCHED_WORKFLOWS.has(run.name) ||
    !Number.isSafeInteger(run.id) || run.id < 1 ||
    !Number.isSafeInteger(run.workflow_id) || run.workflow_id < 1 ||
    !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 || run.run_attempt > 1000
  ) return null;

  return Object.freeze({
    eventId: `ci:${run.id}:${run.run_attempt}`,
    signalCode: "ci_workflow_failure",
  });
}

// A replayed completion event is not evidence that the workflow is still
// failing. Check the newest trusted main run before creating a task.
export async function isCurrentWorkflowFailure({ run, repository, githubToken, fetchImpl = fetch }) {
  if (!safeRepository(repository) || !Number.isSafeInteger(run?.workflow_id) || run.workflow_id < 1 ||
      typeof githubToken !== "string" || !githubToken) throw new Error("invalid_workflow_evidence");
  const response = await fetchImpl(
    `https://api.github.com/repos/${repository}/actions/workflows/${run.workflow_id}/runs?branch=main&per_page=20`,
    { headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${githubToken}`,
      "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(15_000) },
  );
  if (!response?.ok) throw new Error("workflow_evidence_unavailable");
  const body = await response.json();
  if (!Array.isArray(body?.workflow_runs) || body.workflow_runs.length > 20) throw new Error("invalid_workflow_evidence");
  const runs = body.workflow_runs.filter(item => item?.workflow_id === run.workflow_id &&
    item.head_branch === "main" && item.head_repository?.full_name === repository &&
    ALLOWED_SOURCE_EVENTS.has(item.event) && Number.isSafeInteger(item.run_number) && item.run_number > 0 &&
    Number.isSafeInteger(item.run_attempt) && item.run_attempt > 0 && item.run_attempt <= 1000 &&
    Number.isSafeInteger(item.id) && item.id > 0);
  runs.sort((a, b) => b.run_number - a.run_number || b.run_attempt - a.run_attempt);
  const latest = runs[0];
  if (!latest) throw new Error("workflow_evidence_unavailable");
  // An ambiguous duplicate cannot establish the latest failure.
  if (runs.some(item => item !== latest && item.run_number === latest.run_number &&
      item.run_attempt === latest.run_attempt && item.id !== latest.id)) throw new Error("invalid_workflow_evidence");
  return latest.id === run.id && latest.run_attempt === run.run_attempt &&
    latest.status === "completed" && ACTIONABLE_FAILURES.has(latest.conclusion);
}

export async function processWorkflowRunFailure({
  event,
  repository,
  bridgeUrl,
  bridgeToken,
  githubToken,
  automaticQwenApproved = false,
  fetchImpl = fetch,
}) {
  const signal = readConfirmedFailure(event, repository);
  if (!signal) return Object.freeze({ status: "ignored" });
  if (!githubToken) throw new Error("INSPECTOR GitHub evidence is not configured");
  if (!await isCurrentWorkflowFailure({ run: event.workflow_run, repository, githubToken, fetchImpl })) {
    return Object.freeze({ status: "superseded" });
  }
  // Observation remains useful while model execution is awaiting approval.
  // Never call the bridge or reserve a model run in this mode.
  if (automaticQwenApproved !== true) return Object.freeze({
    status: "observed_without_dispatch", signal_code: signal.signalCode,
    run_id: event.workflow_run.id, run_attempt: event.workflow_run.run_attempt,
  });
  if (!bridgeUrl || !bridgeToken) throw new Error("INSPECTOR bridge is not configured");

  const enqueue = await enqueueInspectorTask({
    url: bridgeUrl,
    token: bridgeToken,
    signalCode: signal.signalCode,
    eventId: signal.eventId,
    occurrences: 1,
    fetchImpl,
  });
  if (!enqueue.task_created) {
    return Object.freeze({ status: "not_queued", reason: enqueue.reason });
  }

  if (!await reserveInspectorDispatch({ url: bridgeUrl, token: bridgeToken, fetchImpl })) {
    return Object.freeze({ status: "queued_without_dispatch", reason: "reservation_unavailable" });
  }
  const [owner, repo] = repository.split("/");
  const response = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/fam-codex-developer.yml/dispatches`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${githubToken}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: "main" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (response?.status !== 204) throw new Error("Qwen workflow dispatch failed");
  return Object.freeze({ status: "queued_and_dispatched" });
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const repository = process.env.GITHUB_REPOSITORY || "";
  if (!eventPath) throw new Error("GitHub event file is unavailable");
  const event = JSON.parse(await readFile(eventPath, "utf8"));
  const result = await processWorkflowRunFailure({
    event,
    repository,
    bridgeUrl: process.env.FAM_AGENT_BRIDGE_URL,
    bridgeToken: process.env.FAM_AGENT_WORKER_TOKEN,
    githubToken: process.env.GITHUB_TOKEN,
    automaticQwenApproved: process.env.FAM_QWEN_AUTONOMY_APPROVED === "true",
  });
  // Persist only validated numeric IDs and a fixed code in the Actions summary.
  if (result.status === "observed_without_dispatch" && process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      "## Проверяющий\nПодтверждён сбой CI, запуск Разработчика ожидает согласования.\n" +
      "Код: " + result.signal_code + "; запуск: " + result.run_id + "; попытка: " + result.run_attempt + ".\n");
  }
  // Emit only a fixed outcome; never print event details, tokens or bridge responses.
  console.log(result.status === "observed_without_dispatch" ? "INSPECTOR confirmed a failure; Qwen approval is required."
    : result.status === "queued_and_dispatched"
    ? "INSPECTOR queued one bounded technical task; Qwen was dispatched."
    : result.status === "queued_without_dispatch"
      ? "INSPECTOR queued a task; dispatch reservation unavailable."
    : result.status === "superseded"
      ? "A newer workflow run supersedes this failure; no task was queued."
    : result.status === "not_queued"
      ? "INSPECTOR did not queue a task (duplicate, cooldown, or active-task limit)."
      : "Workflow event did not meet the confirmed-failure policy.");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(() => {
    console.error("INSPECTOR failure handling failed; no event details were logged.");
    process.exitCode = 1;
  });
}
