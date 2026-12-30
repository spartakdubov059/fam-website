import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  processWorkflowRunFailure,
  readConfirmedFailure,
  isCurrentWorkflowFailure,
} from "../../scripts/fam-inspector-workflow-failure.mjs";

const repository = "spartakdubov059/fam-website";
const workflow = await readFile(new URL("../../.github/workflows/fam-inspector-workflow-failure.yml", import.meta.url), "utf8");
const coderWorkflow = await readFile(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
const handlerSource = await readFile(new URL("../../scripts/fam-inspector-workflow-failure.mjs", import.meta.url), "utf8");
const event = (overrides = {}) => ({
  action: "completed",
  workflow_run: {
    id: 45186664053,
    workflow_id: 123,
    run_number: 10,
    run_attempt: 1,
    name: "FAM agent governance",
    status: "completed",
    conclusion: "failure",
    event: "push",
    head_branch: "main",
    head_repository: { full_name: repository },
    ...overrides,
  },
});
const currentRun = overrides => ({ ...event().workflow_run, ...overrides });
const withCurrentFailure = (handler, attempt = 1) => async (url, options) => {
  if (url.includes("/actions/workflows/123/runs?")) return {
    ok: true, json: async () => ({ workflow_runs: [currentRun({ run_attempt: attempt })] }),
  };
  return handler(url, options);
};

test("only actionable failures from allowlisted main pushes or schedules are accepted", () => {
  assert.deepEqual(readConfirmedFailure(event(), repository), {
    eventId: "ci:45186664053:1",
    signalCode: "ci_workflow_failure",
  });
  for (const conclusion of ["timed_out", "startup_failure"]) {
    assert.deepEqual(readConfirmedFailure(event({ conclusion }), repository), {
      eventId: "ci:45186664053:1",
      signalCode: "ci_workflow_failure",
    });
  }
  for (const candidate of [
    event({ conclusion: "success" }),
    event({ conclusion: "cancelled" }),
    event({ status: "in_progress" }),
    event({ event: "pull_request" }),
    event({ event: "workflow_dispatch" }),
    event({ head_branch: "feature/untrusted" }),
    event({ head_repository: { full_name: "attacker/fork" } }),
    event({ name: "FAM — publish Netlify production from main" }),
    event({ id: "raw-log-data" }),
    event({ workflow_id: null }),
    event({ run_attempt: 1001 }),
    { action: "requested", workflow_run: event().workflow_run },
  ]) assert.equal(readConfirmedFailure(candidate, repository), null);
  assert.equal(readConfirmedFailure(event(), "bad repo value"), null);
});

test("GitHub trigger watches core agents and their verification without watching itself", () => {
  const watchedSection = workflow.match(/workflows:\s*([\s\S]*?)\s*types:/)?.[1] || "";
  assert.deepEqual(watchedSection.match(/^\s*- .+$/gm)?.map((line) => line.trim()), [
    "- FAM agent governance",
    "- FAM local AI developer",
    "- FAM owner staff integration",
    "- Moderation regression tests",
    "- FAM staff schedule watchdog",
  ]);
  assert.match(workflow, /types: \[completed\]/);
  assert.match(workflow, /workflow_run\.event == 'push' \|\| github\.event\.workflow_run\.event == 'schedule'/);
  assert.match(workflow, /timed_out/);
  assert.match(workflow, /startup_failure/);
  assert.match(workflow, /workflow_run\.head_branch == 'main'/);
  assert.match(workflow, /workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(workflow, /actions:\s*write/);
  assert.doesNotMatch(workflow, /pull_request|schedule:/);
  assert.match(workflow, /persist-credentials: false/);
});

test("failed post-merge verification reaches the bounded inspector, but PR checks do not", () => {
  for (const name of ["FAM owner staff integration", "Moderation regression tests"]) {
    assert.deepEqual(readConfirmedFailure(event({ name }), repository), {
      eventId: "ci:45186664053:1", signalCode: "ci_workflow_failure",
    });
    assert.equal(readConfirmedFailure(event({ name, event: "pull_request" }), repository), null);
    assert.equal(readConfirmedFailure(event({ name, conclusion: "success" }), repository), null);
  }
  assert.equal(readConfirmedFailure(event({ name: "FAM Inspector confirmed agent workflow failures" }), repository), null);
});

test("INSPECTOR dispatch requires separate Qwen approval", () => {
  assert.match(coderWorkflow, /^\s*workflow_dispatch:\s*$/m);
  assert.match(coderWorkflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(coderWorkflow, /vars\.FAM_QWEN_AUTONOMY_APPROVED == 'true'/);
  assert.match(handlerSource, /fam-codex-developer\.yml\/dispatches/);
});

test("accepted failure sends only a fixed signal, then dispatches one Qwen workflow", async () => {
  const calls = [];
  const result = await processWorkflowRunFailure({ automaticQwenApproved: true,
    event: event({ name: "FAM local AI developer", run_attempt: 2 }),
    repository,
    bridgeUrl: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    bridgeToken: "test-bridge-token",
    githubToken: "test-github-token",
    fetchImpl: withCurrentFailure(async (url, options) => {
      calls.push({ url, options });
      if (url.startsWith("https://example.invalid/")) {
        if (JSON.parse(options.body).action === "reserve_inspector_dispatch")
          return { ok: true, json: async () => ({ ok: true, reserved: true }) };
        return { ok: true, json: async () => ({ ok: true, task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" }) };
      }
      return { status: 204 };
    }, 2),
  });

  assert.deepEqual(result, { status: "queued_and_dispatched" });
  assert.equal(calls.length, 3);
  assert.deepEqual(JSON.parse(calls[1].options.body), { action: "reserve_inspector_dispatch" });
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    action: "inspector_enqueue",
    signal_code: "ci_workflow_failure",
    event_id: "ci:45186664053:2",
    occurrences: 1,
  });
  assert.equal(calls[2].url, "https://api.github.com/repos/spartakdubov059/fam-website/actions/workflows/fam-codex-developer.yml/dispatches");
  assert.deepEqual(JSON.parse(calls[2].options.body), { ref: "main" });
  assert.equal(calls[2].options.headers.Authorization, "Bearer test-github-token");
  assert.doesNotMatch(calls[0].options.body, /student|secret|branch|sha|log/i);
});

test("dedupe or queue limits do not start a second Qwen run", async () => {
  let calls = 0;
  const result = await processWorkflowRunFailure({ automaticQwenApproved: true,
    event: event(), repository,
    bridgeUrl: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    bridgeToken: "test-bridge-token", githubToken: "test-github-token",
    fetchImpl: withCurrentFailure(async () => {
      calls += 1;
      return { ok: true, json: async () => ({ ok: true, task_created: false, reason: "signal_cooldown" }) };
    }),
  });
  assert.deepEqual(result, { status: "not_queued", reason: "signal_cooldown" });
  assert.equal(calls, 1);
});

test("ignored and malformed events cannot contact Supabase or GitHub", async () => {
  let calls = 0;
  const result = await processWorkflowRunFailure({ automaticQwenApproved: true,
    event: event({ conclusion: "success" }), repository,
    fetchImpl: async () => { calls += 1; throw new Error("must not call network"); },
  });
  assert.deepEqual(result, { status: "ignored" });
  assert.equal(calls, 0);
});

test("replayed failures cannot enqueue after a newer run or attempt", async () => {
  for (const newer of [
    currentRun({ id: 45186664054, run_number: 11, conclusion: "success" }),
    currentRun({ id: 45186664054, run_number: 11, status: "in_progress", conclusion: null }),
    currentRun({ run_attempt: 2, conclusion: "success" }),
  ]) {
    const calls = [];
    const result = await processWorkflowRunFailure({ automaticQwenApproved: true,
      event: event(), repository, bridgeUrl: "https://example.invalid/bridge",
      bridgeToken: "test-bridge-token", githubToken: "test-github-token",
      fetchImpl: async (url) => {
        calls.push(url);
        assert.match(url, /api.github.com\/repos\/.*\/actions\/workflows\/123\/runs\?/);
        return { ok: true, json: async () => ({ workflow_runs: [newer, currentRun()] }) };
      },
    });
    assert.deepEqual(result, { status: "superseded" });
    assert.equal(calls.length, 1);
  }
});

test("unavailable or ambiguous GitHub evidence cannot enqueue", async () => {
  for (const response of [
    { ok: false },
    { ok: true, json: async () => ({ workflow_runs: [] }) },
    { ok: true, json: async () => ({ workflow_runs: [currentRun(), currentRun({ id: 999 })] }) },
  ]) {
    await assert.rejects(() => isCurrentWorkflowFailure({
      run: currentRun(), repository, githubToken: "test-github-token", fetchImpl: async () => response,
    }));
  }
});

test("GitHub API errors fail closed without starting another action", async () => {
  let calls = 0;
  await assert.rejects(() => processWorkflowRunFailure({ automaticQwenApproved: true,
    event: event(), repository,
    bridgeUrl: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    bridgeToken: "test-bridge-token", githubToken: "test-github-token",
    fetchImpl: withCurrentFailure(async (url, options) => {
      calls += 1;
      if (!url.startsWith("https://example.invalid/")) return { status: 403 };
      if (JSON.parse(options.body).action === "reserve_inspector_dispatch")
        return { ok: true, json: async () => ({ ok: true, reserved: true }) };
      return { ok: true, json: async () => ({ ok: true, task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" }) };
    }),
  }), /Qwen workflow dispatch failed/);
  assert.equal(calls, 3);
});

test("no dispatch without a reservation", async () => {
  const calls = [];
  const result = await processWorkflowRunFailure({ automaticQwenApproved: true,
    event: event(), repository, bridgeUrl: "https://example.invalid/bridge",
    bridgeToken: "test-bridge-token", githubToken: "test-github-token",
    fetchImpl: withCurrentFailure(async (url, options) => {
      calls.push(url);
      const action = JSON.parse(options.body).action;
      return { ok: true, json: async () => action === "inspector_enqueue"
        ? { ok: true, task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" }
        : { ok: true, reserved: false } };
    }),
  });
  assert.equal(result.status, "queued_without_dispatch");
  assert.equal(calls.length, 2);
  assert.ok(calls.every((url) => url.startsWith("https://example.invalid/")));
});

test("unapproved inspector records a verified failure without calling the bridge or Qwen", async () => {
  const calls = [];
  const result = await processWorkflowRunFailure({
    event: event(), repository, githubToken: "test-github-token",
    bridgeUrl: "https://example.invalid/bridge", bridgeToken: "test-bridge-token",
    fetchImpl: withCurrentFailure(async url => { calls.push(url); throw Error("unexpected request"); }),
  });
  assert.deepEqual(result, { status: "observed_without_dispatch", signal_code: "ci_workflow_failure",
    run_id: 45186664053, run_attempt: 1 });
  assert.deepEqual(calls, []);
  assert.deepEqual(await processWorkflowRunFailure({ event: event({conclusion:"success"}), repository,
    fetchImpl: async () => { throw Error("unexpected request"); } }), {status:"ignored"});
});

test("recurrence requires the same failed step after an intervening success", async () => {
  const { classifyRecurringStep, inspectRecurringFailure } = await import("../../scripts/fam-inspector-workflow-failure.mjs");
  const run = currentRun({ run_number: 10 });
  const history = [run, currentRun({ id: 2, run_number: 9, conclusion: "success" }),
    currentRun({ id: 3, run_number: 8 })];
  const jobs = [{ name: "test", status: "completed", conclusion: "failure",
    steps: [{ name: "security", conclusion: "failure" }] }];
  const args = { run, history, currentJobs: jobs, previousJobs: jobs, repository };
  assert.equal(classifyRecurringStep(args), "same_step_after_success");
  assert.equal(classifyRecurringStep({ ...args, previousJobs: [{ ...jobs[0], name: "other" }] }), "not_observed");
  assert.equal(classifyRecurringStep({ ...args, history: [run] }), "not_observed");
  assert.equal(classifyRecurringStep({ ...args, currentJobs: Array(100).fill(jobs[0]) }), "unknown");
  assert.equal(classifyRecurringStep({ ...args, history: Array(21).fill(run) }), "unknown");
  assert.equal(await inspectRecurringFailure({ run, repository, githubToken: "test",
    fetchImpl: async () => { throw new Error("private diagnostic"); } }), "unknown");
  const calls = [];
  assert.equal(await inspectRecurringFailure({ run, repository, githubToken: "test", fetchImpl: async url => {
    calls.push(url);
    return { ok: true, json: async () => url.includes("/workflows/") ? { workflow_runs: history } : { jobs } };
  }}), "same_step_after_success");
  assert.equal(calls.length, 3);
});
