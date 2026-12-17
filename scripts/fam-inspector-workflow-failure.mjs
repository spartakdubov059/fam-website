import { readFile } from "node:fs/promises";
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
    !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 || run.run_attempt > 1000
  ) return null;

  return Object.freeze({
    eventId: `ci:${run.id}:${run.run_attempt}`,
    signalCode: "ci_workflow_failure",
  });
}

export async function processWorkflowRunFailure({
  event,
  repository,
  bridgeUrl,
  bridgeToken,
  githubToken,
  fetchImpl = fetch,
}) {
  const signal = readConfirmedFailure(event, repository);
  if (!signal) return Object.freeze({ status: "ignored" });
  if (!bridgeUrl || !bridgeToken || !githubToken) {
    throw new Error("INSPECTOR failure handler is not configured");
  }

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
  });
  // Emit only a fixed outcome; never print event details, tokens or bridge responses.
  console.log(result.status === "queued_and_dispatched"
    ? "INSPECTOR queued one bounded technical task; Qwen was dispatched."
    : result.status === "queued_without_dispatch"
      ? "INSPECTOR queued a task; dispatch reservation unavailable."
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
