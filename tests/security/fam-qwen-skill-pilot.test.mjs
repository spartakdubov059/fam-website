import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { assertExpectedPatchPaths, classifyModelLogDiagnostic, classifyRunnerError, loadPilotManifest, summarizeComparison } from "../../scripts/fam-qwen-skill-pilot.mjs";

test("pilot manifest covers six engineering skills, including one real FAM source helper", () => {
  const manifest = loadPilotManifest();
  assert.equal(manifest.cases.length, 6);
  for (const item of manifest.cases) {
    assert.ok(item.target_path === "index.html" || item.target_path.startsWith("tests/fixtures/qwen-skill-pilot/"));
    assert.ok(item.source_path === "index.html" || item.source_path.startsWith("tests/fixtures/qwen-skill-pilot/"));
    assert.ok(item.acceptance_test === "tests/agent-benchmark/time-ago.test.mjs" || item.acceptance_test.startsWith("tests/agent-benchmark/qwen-skill-pilot/"));
    assert.ok(item.task.includes(item.target_path));
    assert.ok(item.task.includes(item.source_path));
    assert.equal(item.expected_changed_paths.length, 1);
    assert.equal(item.expected_changed_paths[0], item.target_path);
  }
});

test("patch allowlist rejects extra, missing and duplicate changed paths", () => {
  assert.deepEqual(assertExpectedPatchPaths(["tests/fixtures/example.mjs"], "tests/fixtures/example.mjs"), ["tests/fixtures/example.mjs"]);
  assert.throws(() => assertExpectedPatchPaths([], "tests/fixtures/example.mjs"), /one-file synthetic scope/);
  assert.throws(() => assertExpectedPatchPaths(["tests/fixtures/example.mjs", "index.html"], "tests/fixtures/example.mjs"), /one-file synthetic scope/);
});

test("pilot runner errors are reduced to fixed diagnostic codes without raw error text", () => {
  assert.deepEqual(classifyRunnerError({ code: "ETIMEDOUT", status: null, message: "private prompt" }), { code: "timeout", exit_code: null });
  assert.deepEqual(classifyRunnerError({ code: "ENOENT", message: "secret path" }), { code: "spawn_failed", exit_code: null });
  assert.deepEqual(classifyRunnerError({ status: 1, stderr: "model output" }), { code: "runner_exit", exit_code: 1 });
  assert.deepEqual(classifyRunnerError({ signal: "SIGTERM", message: "private output" }), { code: "runner_signal", exit_code: null });
  assert.deepEqual(classifyRunnerError(new Error("untrusted raw output")), { code: "runner_error", exit_code: null });
});

test("pilot model diagnostics classify terminal failures without returning log content", () => {
  const terminal = "Local model failed to return a schema-complete JSON object after one retry:";
  for (const [message, code] of [
    ["Local inference timed out after 45 minutes.", "model_timeout"],
    ["Local inference failed with HTTP 429", "http_429"],
    ["Local inference failed with HTTP 503", "http_5xx"],
    ["Local inference failed with HTTP 403", "http_4xx"],
    ["Local model did not return a valid JSON object.", "invalid_model_json"],
    ["model response is missing required fields: private-value", "invalid_model_schema"],
    ["connect ECONNREFUSED private-value", "transport_error"],
    ["private-value", "model_error_unclassified"],
  ]) assert.equal(classifyModelLogDiagnostic(`${terminal} ${message}`), code);
  assert.equal(classifyModelLogDiagnostic("private-value without terminal error"), null);
  assert.equal(classifyModelLogDiagnostic(`${terminal} HTTP 503\n${terminal} Local inference failed with HTTP 429`), "http_429");
});

test("generated tests run in a networkless, read-only container without repository secrets", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/qwen-skill-pilot.yml", import.meta.url), "utf8");
  assert.match(workflow, /'--network', 'none'/);
  assert.match(workflow, /'--read-only'/);
  assert.match(workflow, /'--cap-drop', 'ALL'/);
  assert.match(workflow, /node:22-alpine@sha256:[a-f0-9]{64}/);
  assert.doesNotMatch(workflow, /secrets\./i);
});

test("one-time push launch is restricted to the pilot branch and explicit allowlisted commit message", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/qwen-skill-pilot.yml", import.meta.url), "utf8");
  assert.match(workflow, /push:\s+branches:\s+- codex\/fam-qwen-skill-pilot-20261215/);
  assert.match(workflow, /startsWith\(github\.event\.head_commit\.message, 'qwen-pilot:'\)/);
  assert.match(workflow, /case_id="\$\{message#qwen-pilot:\}"/);
  for (const id of ["time-ago", "visual-accessibility", "test-writing", "optimization", "server-retry", "security-path"]) {
    assert.match(workflow, new RegExp(`\\b${id}\\b`));
  }
  assert.match(workflow, /A single allowlisted pilot case must be selected/);
  assert.match(workflow, /item\.acceptance_test === "tests\/agent-benchmark\/time-ago\.test\.mjs"/);
});

test("paired workflow uses the exact baseline and candidate revisions recorded in the manifest", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/qwen-skill-pilot.yml", import.meta.url), "utf8");
  const manifest = loadPilotManifest();
  const baseline = workflow.match(/^      BASELINE_SHA: ([a-f0-9]{40})$/m)?.[1];
  const candidate = workflow.match(/^      CANDIDATE_SHA: ([a-f0-9]{40})$/m)?.[1];
  assert.equal(baseline, manifest.baseline_revision);
  assert.equal(candidate, manifest.candidate_revision);
});

test("pilot uses the production Qwen context and reasoning settings", () => {
  const pilot = readFileSync(new URL("../../.github/workflows/qwen-skill-pilot.yml", import.meta.url), "utf8");
  const production = readFileSync(new URL("../../.github/workflows/fam-codex-developer.yml", import.meta.url), "utf8");
  for (const workflow of [pilot, production]) {
    assert.match(workflow, /-c 16384 -t 4 -np 1 --reasoning off/);
  }
});

test("paired workflow runner script is valid JavaScript", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/qwen-skill-pilot.yml", import.meta.url), "utf8");
  const marker = "node --input-type=module - \"$CASE_ID\" \"$RUNNER_TEMP/qwen-baseline\" \"$RUNNER_TEMP/qwen-candidate\" <<'NODE'\n";
  const start = workflow.indexOf(marker);
  assert.notEqual(start, -1);
  const bodyStart = start + marker.length;
  const endMarker = /\n\s+NODE\n/g;
  endMarker.lastIndex = bodyStart;
  const endMatch = endMarker.exec(workflow);
  assert.ok(endMatch);
  const directory = mkdtempSync(resolve(tmpdir(), "fam-qwen-pilot-workflow-"));
  const scriptPath = resolve(directory, "paired-runner.mjs");
  try {
    writeFileSync(scriptPath, workflow.slice(bodyStart, endMatch.index));
    execFileSync(process.execPath, ["--check", scriptPath]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("comparison requires paired identical model and task measurements", () => {
  const manifest = loadPilotManifest();
  const row = (variant, passed, caseId = "time-ago") => ({
    variant,
    case_id: caseId,
    model: manifest.model,
    revision: variant === "baseline" ? manifest.baseline_revision : manifest.candidate_revision,
    task_sha256: createHash("sha256").update(manifest.cases.find((item) => item.id === caseId).task).digest("hex"),
    patch_available: passed,
    qa_passed: passed,
    elapsed_seconds: variant === "baseline" ? 20 : 10,
    model_retry_attempts: 0,
    codex_interventions: 0,
  });
  const result = summarizeComparison([row("baseline", false), row("candidate", true)]);
  assert.equal(result.baseline_success_rate, 0);
  assert.equal(result.candidate_success_rate, 1);
  assert.equal(result.complete, false);
  assert.equal(result.remaining_cases, 5);
  assert.equal(result.candidate_errors, 0);
  assert.equal(result.comparisons[0].time_delta_seconds, -10);
  assert.throws(() => summarizeComparison([row("baseline", false)]), /before\/after pair/);
  assert.throws(() => summarizeComparison([row("baseline", false), { ...row("candidate", true), task_sha256: createHash("sha256").update("different task").digest("hex") }]), /same model and exact task/);
  assert.throws(() => summarizeComparison([row("baseline", false), { ...row("candidate", true), revision: "unexpected" }]), /invalid or missing measured fields/);
  assert.throws(() => summarizeComparison([row("baseline", false), { ...row("candidate", true), task_sha256: "not-a-sha256" }]), /invalid or missing measured fields/);
  const allRows = manifest.cases.flatMap((item) => [row("baseline", false, item.id), row("candidate", true, item.id)]);
  const complete = summarizeComparison(allRows);
  assert.equal(complete.complete, true);
  assert.equal(complete.remaining_cases, 0);
  assert.equal(complete.candidate_success_rate, 1);
});

test("CLI combines separate per-case artifacts and marks the full pilot complete", () => {
  const manifest = loadPilotManifest();
  const directory = mkdtempSync(resolve(tmpdir(), "fam-qwen-pilot-results-"));
  try {
    const files = manifest.cases.map((item, index) => {
      const make = (variant, passed) => ({
        variant,
        case_id: item.id,
        model: manifest.model,
        revision: variant === "baseline" ? manifest.baseline_revision : manifest.candidate_revision,
        task_sha256: createHash("sha256").update(item.task).digest("hex"),
        patch_available: passed,
        qa_passed: passed,
        elapsed_seconds: index + 10,
        model_retry_attempts: 0,
        codex_interventions: 0,
      });
      const path = resolve(directory, `${item.id}.json`);
      writeFileSync(path, JSON.stringify([make("baseline", false), make("candidate", true)]));
      return path;
    });
    const output = execFileSync(process.execPath, [
      resolve("scripts/fam-qwen-skill-pilot.mjs"), "--score", ...files,
    ], { encoding: "utf8" });
    const summary = JSON.parse(output);
    assert.equal(summary.complete, true);
    assert.equal(summary.cases, 6);
    assert.equal(summary.baseline_success_rate, 0);
    assert.equal(summary.candidate_success_rate, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("reused baseline records the exact measured task and revision", () => {
  const snapshot = JSON.parse(readFileSync("docs/FAM_QWEN_PILOT_BASELINE_TIME_AGO.json", "utf8"));
  const manifest = loadPilotManifest();
  const task = manifest.cases.find((entry) => entry.id === "time-ago").task;
  assert.equal(snapshot.row.revision, manifest.baseline_revision);
  assert.equal(snapshot.row.model, manifest.model);
  assert.equal(snapshot.row.task_sha256, createHash("sha256").update(task).digest("hex"));
  assert.equal(snapshot.row.qa_passed, false);
  assert.equal(snapshot.row.inference_error_code, "timeout");
  assert.match(snapshot.source_run, /\/actions\/runs\/49880669919$/);
});
