import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TASK_PROMPTS,
  TASK_CONTRACT,
  validateClaimResponse,
  chooseResultCode,
  readTaskSummary,
  bridgeRequest,
  coderBridgeRequest,
  isRunScopedWorkerId,
  buildAdvanceRequestBody,
} from "../../scripts/fam-agent-bridge.mjs";

const id = "123e4567-e89b-42d3-a456-426614174000";
const revision = "abcdef0123456789abcdef0123456789abcdef01";
const branch = "codex/fam-legal-consultation-20261127";

test("accepts a single allowlisted aggregate task", () => {
  const task = validateClaimResponse({
    ok: true,
    task: {
      id,
      task_key: "audit_frontend_runtime",
      event_code: "js_runtime",
      page_area: "other",
      occurrences: 7,
    },
  }, revision, branch);
  assert.equal(task.id, id);
  assert.match(task.prompt, /js_runtime/);
  assert.match(task.prompt, /index\.html/);
  assert.match(task.prompt, /window\.onerror/);
  assert.match(task.prompt, /window\.onunhandledrejection/);
  assert.equal(Object.keys(TASK_PROMPTS).length, 5);
  assert.equal(task.contract, TASK_CONTRACT);
  assert.match(task.prompt, /Карточка задачи:/);
  assert.match(task.prompt, /"risk_categories":\[\]/);
  assert.match(task.prompt, /required_checks/);
  assert.ok(task.contract.acceptance.includes("При отсутствии подтверждённого дефекта вернуть no_patch."));
  assert.ok(task.contract.limits.some((item) => item.includes("Нет секретов")));
  assert.match(task.prompt, /Предварительная консультация LEGAL/);
  assert.match(task.prompt, /"scope":"FAM_CURRENT"/);
  assert.match(task.prompt, /"revision":"abcdef0123456789abcdef0123456789abcdef01"/);
  assert.match(task.prompt, /"legal_opinion":false/);
  assert.match(task.prompt, /"release_authority":false/);
});

test("accepts a bounded private owner code request only with the exact owner queue shape", () => {
  const instruction = "Создай зимний вариант оформления главной страницы без пользовательских данных";
  const task = validateClaimResponse({ ok: true, task: {
    id,
    task_key: "owner_code_request",
    event_code: "owner_request",
    page_area: "other",
    occurrences: 0,
    task_instruction: instruction,
  } }, revision, branch);
  assert.equal(task.privateOwnerRequest, true);
  assert.match(task.prompt, /недоверенный текст/);
  assert.match(task.prompt, /Создай зимний вариант/);
  assert.match(task.prompt, /Предварительная консультация LEGAL/);
  assert.match(task.prompt, /student_data_handling/);
  assert.ok(task.contract.acceptance.includes("Patch ожидает независимую QA и решения владельца; auto-merge запрещён."));
  for (const overrides of [
    { event_code: "js_runtime" },
    { page_area: "auth" },
    { occurrences: 1 },
    { task_instruction: "" },
    { task_instruction: "x".repeat(1601) },
  ]) {
    assert.throws(() => validateClaimResponse({ ok: true, task: {
      id, task_key: "owner_code_request", event_code: "owner_request", page_area: "other", occurrences: 0,
      task_instruction: instruction, ...overrides,
    } }));
  }
});

test("accepts only fixed INSPECTOR infrastructure signals and rejects scope mismatch", () => {
  const task = validateClaimResponse({
    ok: true,
    task: { id, task_key: "audit_agent_infrastructure", event_code: "synthetic_ci_workflow_failure", page_area: "agent_infrastructure", occurrences: 1 },
  }, revision, branch);
  assert.match(task.prompt, /без чтения журналов GitHub/);
  assert.match(task.prompt, /"risk_categories":\["access_control","external_processing"\]/);
  assert.match(task.prompt, /"signal_source":"allowlisted_task_scope_and_declared_paths"/);
  assert.match(task.prompt, /"legal_opinion":false/);
  assert.match(task.prompt, /"release_authority":false/);
  assert.throws(() => validateClaimResponse({
    ok: true,
    task: { id, task_key: "audit_agent_infrastructure", event_code: "js_runtime", page_area: "agent_infrastructure", occurrences: 1 },
  }, revision, branch));
  assert.throws(() => validateClaimResponse({
    ok: true,
    task: { id, task_key: "audit_frontend_runtime", event_code: "ci_workflow_failure", page_area: "agent_infrastructure", occurrences: 1 },
  }, revision, branch));
});

test("accepts an empty queue", () => {
  assert.equal(validateClaimResponse({ ok: true, task: null }), null);
});

test("legal preflight fails closed when the checkout revision is missing", () => {
  assert.throws(() => validateClaimResponse({
    ok: true,
    task: { id, task_key: "audit_accessibility", event_code: "js_runtime", page_area: "other", occurrences: 1 },
  }, undefined, branch), /exact 40-character revision/);
});

test("rejects unapproved task keys and malformed task identifiers", () => {
  assert.throws(() => validateClaimResponse({
    ok: true, task: { id, task_key: "run_sql", event_code: "js_runtime", page_area: "other", occurrences: 1 },
  }, revision, branch));
  assert.throws(() => validateClaimResponse({
    ok: true, task: { id: "not-a-uuid", task_key: "audit_accessibility", event_code: "js_runtime", page_area: "other", occurrences: 1 },
  }, revision, branch));
});

test("rejects non-aggregate and out-of-range payloads", () => {
  for (const occurrences of [-1, 1001, 1.5, "4"]) {
    assert.throws(() => validateClaimResponse({
      ok: true, task: { id, task_key: "audit_accessibility", event_code: "js_runtime", page_area: "other", occurrences },
    }, revision, branch));
  }
});

test("maps model results to fixed result codes only", () => {
  assert.equal(chooseResultCode({ finding_status: "issue_found", patch_available: true }), "model_generated");
  assert.equal(chooseResultCode({ finding_status: "no_issue", patch_available: false }), "model_no_patch");
  assert.equal(chooseResultCode({ finding_status: "blocked" }), "model_blocked");
  assert.equal(chooseResultCode(null), "model_failed");
  assert.equal(chooseResultCode({}, false), "model_failed");
});

test("advance accepts only bridge-supported stages and requires exact PR evidence", () => {
  assert.deepEqual(buildAdvanceRequestBody({ taskId: id, stage: "qa_passed" }), {
    action: "advance", task_id: id, stage: "qa_passed",
  });
  assert.deepEqual(buildAdvanceRequestBody({
    taskId: id,
    stage: "pr_created",
    prNumber: "4243",
    prUrl: "https://github.com/spartakdubov059/fam-website/pull/4243",
    commitSha: "0123456789abcdef0123456789abcdef01234567",
  }), {
    action: "advance",
    task_id: id,
    stage: "pr_created",
    pr_number: 4243,
    pr_url: "https://github.com/spartakdubov059/fam-website/pull/4243",
    commit_sha: "0123456789abcdef0123456789abcdef01234567",
  });

  for (const stage of ["owner_approved", "merged", "postmerge_verified", "unknown"]) {
    assert.throws(() => buildAdvanceRequestBody({ taskId: id, stage }), /Unsupported lifecycle stage/);
  }
  for (const evidence of [
    { prNumber: "not-a-number", prUrl: "https://github.com/spartakdubov059/fam-website/pull/42", commitSha: "0".repeat(40) },
    { prNumber: "42", prUrl: "https://github.com/example/other/pull/42", commitSha: "0".repeat(40) },
    { prNumber: "42", prUrl: "https://github.com/spartakdubov059/fam-website/pull/42", commitSha: "not-a-sha" },
  ]) {
    assert.throws(() => buildAdvanceRequestBody({ taskId: id, stage: "pr_created", ...evidence }), /valid PR number, URL and head SHA/);
  }
  assert.throws(() => buildAdvanceRequestBody({ taskId: id, stage: "qa_passed", prNumber: "42" }), /only valid for pr_created/);
  assert.throws(() => buildAdvanceRequestBody({ taskId: "bad-id", stage: "qa_passed" }), /valid task identifier/);
});

test("reads the persisted model summary before selecting a queue result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fam-agent-bridge-"));
  const summaryPath = join(directory, "summary.json");
  const expected = { finding_status: "needs_research", patch_available: false };

  try {
    await writeFile(summaryPath, JSON.stringify(expected), "utf8");
    const summary = await readTaskSummary(summaryPath);
    assert.deepEqual(summary, expected);
    assert.equal(chooseResultCode(summary, true), "model_no_patch");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("missing or malformed summaries map to a safe null result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "fam-agent-bridge-invalid-"));
  const malformedPath = join(directory, "malformed.json");

  try {
    await writeFile(malformedPath, "{invalid json", "utf8");
    assert.equal(await readTaskSummary(""), null);
    assert.equal(await readTaskSummary(join(directory, "missing.json")), null);
    assert.equal(await readTaskSummary(malformedPath), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("bridge request never logs or returns the supplied token", async () => {
  let captured;
  const data = await bridgeRequest({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "secret-test-token",
    body: { action: "claim" },
    fetchImpl: async (_url, options) => {
      captured = options;
      return { ok: true, json: async () => ({ ok: true, task: null }) };
    },
  });
  assert.equal(data.task, null);
  assert.equal(captured.headers["x-fam-agent-token"], "secret-test-token");
  assert.equal(JSON.stringify(data).includes("secret-test-token"), false);
});

test("each Qwen bridge action requires and forwards a run-scoped worker identity", async () => {
  const workerId = "fam-agent-qwen-coder-v1-123456789-2";
  assert.equal(isRunScopedWorkerId(workerId), true);
  assert.equal(isRunScopedWorkerId("fam-agent-qwen-coder-v1"), false);
  assert.equal(isRunScopedWorkerId("fam-agent-qwen-coder-v1-123-0"), false);
  assert.equal(isRunScopedWorkerId("fam-agent-qwen-coder-v1-123-extra"), false);

  let captured;
  const result = await coderBridgeRequest({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "secret-test-token",
    workerId,
    body: { action: "claim" },
    fetchImpl: async (_url, options) => {
      captured = options;
      return { ok: true, json: async () => ({ ok: true, task: null }) };
    },
  });
  assert.equal(result.task, null);
  assert.deepEqual(JSON.parse(captured.body), { action: "claim", worker_id: workerId });
  await assert.rejects(coderBridgeRequest({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "secret-test-token",
    workerId: "fam-agent-qwen-coder-v1",
    body: { action: "claim" },
    fetchImpl: async () => { throw new Error("must not send a request"); },
  }), /run-scoped Qwen worker identity/);
});

test("finish request logs only fixed diagnostics when the edge rejects it", async () => {
  const messages = [];
  const originalError = console.error;
  console.error = (...args) => messages.push(args.join(" "));
  try {
    await assert.rejects(bridgeRequest({
      url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
      token: "secret-test-token",
      body: { action: "finish", task_id: "e6044c1e-0234-43d1-bb61-f27602b7f951", result_code: "model_no_patch" },
      fetchImpl: async (_url, options) => {
        assert.equal(options.body.length, 99);
        return {
          ok: false,
          status: 400,
          headers: new Headers({ "X-FAM-Diagnostic-Id": "123e4567-e89b-42d3-a456-426614174000" }),
          json: async () => ({ error_code: "invalid_action", stage: "action_validation", diagnostic_id: "123e4567-e89b-42d3-a456-426614174000" }),
        };
      },
    }), /HTTP 400 invalid_action at action_validation/);
  } finally {
    console.error = originalError;
  }
  assert.equal(messages.length, 1);
  assert.match(messages[0], /"request_bytes":99/);
  assert.match(messages[0], /"result_code":"model_no_patch"/);
  assert.doesNotMatch(messages[0], /secret-test-token|e6044c1e-0234-43d1-bb61-f27602b7f951/);
});

import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL("../../supabase/migrations/20261111153059_fam_agent_coder_queue_bridge.sql", import.meta.url),
  "utf8",
);
const edgeSource = readFileSync(
  new URL("../../supabase/functions/fam-agent-coder-bridge/index.ts", import.meta.url),
  "utf8",
);
const bridgeSource = readFileSync(new URL(
  "../../scripts/fam-agent-bridge.mjs",
  import.meta.url,
), "utf8");
const workflow = readFileSync(new URL(
  "../../.github/workflows/fam-codex-developer.yml",
  import.meta.url,
), "utf8");

test("SQL bridge functions are invoker-only and restricted to service_role", () => {
  assert.match(migration, /security invoker/gi);
  assert.match(migration, /set search_path = ''/gi);
  assert.match(migration, /revoke all on function public\.claim_fam_agent_coder_tasks[^;]+from public,anon,authenticated/i);
  assert.match(migration, /grant execute on function public\.claim_fam_agent_coder_tasks[^;]+to service_role/i);
  assert.match(migration, /revoke all on function public\.finish_fam_agent_coder_task[^;]+from public,anon,authenticated/i);
  assert.match(migration, /grant execute on function public\.finish_fam_agent_coder_task[^;]+to service_role/i);
});

test("SQL claim returns only aggregate allowlisted fields", () => {
  const returned = migration.match(/returns table \(([\s\S]*?)\)\nlanguage plpgsql/i)?.[1] ?? "";
  assert.match(returned, /id uuid/i);
  assert.match(returned, /task_key text/i);
  assert.match(returned, /event_code text/i);
  assert.match(returned, /page_area text/i);
  assert.match(returned, /occurrences integer/i);
  assert.doesNotMatch(returned, /title|description|payload|email|user_id/i);
  assert.match(migration, /t\.approval_required = false/);
  assert.match(migration, /t\.source in \('system', 'scheduled_audit'\)/);
  assert.match(migration, /for update skip locked/i);
});

test("Edge Function exposes only fixed RPC names and rejects browser origins", () => {
  assert.match(edgeSource, /origin_not_allowed/);
  assert.match(edgeSource, /request_too_large/);
  assert.match(edgeSource, /claim_fam_agent_coder_tasks/);
  assert.match(edgeSource, /finish_fam_agent_coder_task/);
  assert.match(edgeSource, /start_fam_agent_coder_task/);
  assert.match(edgeSource, /heartbeat_fam_agent_coder_task/);
  assert.match(edgeSource, /advance_fam_agent_coder_task/);
  assert.match(edgeSource, /"qa_unavailable"/);
  assert.match(edgeSource, /"pr_ci_failed"/);
  assert.match(edgeSource, /"pr_creation_failed"/);
  assert.match(edgeSource, /\["pr_created", "pr_ci_failed"\].includes\(body\.stage\)/);
  assert.match(edgeSource, /resolve_fam_agent_coder_lifecycle/);
  assert.doesNotMatch(edgeSource, /body\.action === "merge"|rpc\(body\./);
  assert.doesNotMatch(edgeSource, /rpc\(body\./);
  assert.match(edgeSource, /sameSecret/);
  assert.match(edgeSource, /WORKER_ID_RE = \/\^fam-agent-qwen-coder-v1-/);
  assert.match(edgeSource, /p_worker_id: body\.worker_id/);
  assert.doesNotMatch(edgeSource, /const WORKER_ID = "fam-agent-qwen-coder-v1"/);
});

test("private owner request text is encoded and bridge credentials are absent from inference environment", () => {
  const inferenceEnv = workflow.match(/env -i \\\n[\s\S]*?node scripts\/run-local-coder\.mjs/)?.[0] ?? "";
  assert.ok(inferenceEnv, "expected an isolated model-controller environment");
  assert.match(inferenceEnv, /FAM_TASK_B64=/);
  assert.doesNotMatch(inferenceEnv, /FAM_AGENT_BRIDGE_TOKEN|FAM_AGENT_WORKER_TOKEN|SUPABASE_/);
  assert.doesNotMatch(inferenceEnv, /FAM_TASK=/);
  assert.match(edgeSource, /task_instruction: task\.task_instruction \?\? null/);
});

test("PR lifecycle metadata is narrowly validated and sent to the fixed RPC", () => {
  assert.match(edgeSource, /p_pr_url: body\.pr_url \?\? null/);
  assert.match(edgeSource, /p_commit_sha: body\.commit_sha \?\? null/);
  assert.match(bridgeSource, /\["pr_created", "pr_ci_failed"\]\.includes\(stage\)/);
  assert.match(bridgeSource, /buildAdvanceRequestBody\(\{/);
  assert.match(bridgeSource, /FAM_PR_URL/);
  assert.match(workflow, /FAM_RESULT_STAGE" == "pr_created" \|\| "\$FAM_RESULT_STAGE" == "pr_ci_failed"/);
  assert.match(edgeSource, /spartakdubov059\/fam-website\/pull/);
  assert.match(edgeSource, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(workflow, /gh pr view "\$PR_NUMBER" --repo "\$GITHUB_REPOSITORY" --json url,headRefOid/);
  assert.match(workflow, /FAM_PR_URL="\$\(jq -er '\.url'/);
  assert.match(workflow, /gh pr view "\$PR_NUMBER" --repo "\$GITHUB_REPOSITORY" --json url,headRefOid/);
});

test("rejects unrecognized telemetry enum values before building a model prompt", () => {
  for (const field of ["event_code", "page_area"]) {
    const task = {
      id,
      task_key: "audit_frontend_runtime",
      event_code: "js_runtime",
      page_area: "other",
      occurrences: 2,
    };
    task[field] = "untrusted arbitrary text";
    assert.throws(() => validateClaimResponse({ ok: true, task }, revision, branch));
  }
});
