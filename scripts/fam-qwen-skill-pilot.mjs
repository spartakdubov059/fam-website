import { existsSync, readFileSync } from "node:fs";

const MANIFEST_PATH = "docs/FAM_QWEN_SKILL_PILOT.json";
const ALLOWED_CATEGORIES = new Set([
  "logic_bug",
  "visual_defect",
  "automated_test_writing",
  "component_optimization",
  "server_error_analysis",
  "isolated_security_bug",
]);

export function loadPilotManifest(path = MANIFEST_PATH) {
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (manifest.schema_version !== 1 || !Array.isArray(manifest.cases) || manifest.cases.length !== 6) {
    throw new Error("Qwen pilot manifest must contain exactly six version-1 cases.");
  }
  const ids = new Set();
  const categories = new Set();
  for (const item of manifest.cases) {
    if (!/^[a-z0-9-]+$/.test(item.id) || ids.has(item.id)) throw new Error("Invalid or duplicate pilot case id.");
    ids.add(item.id);
    if (!ALLOWED_CATEGORIES.has(item.category) || categories.has(item.category)) {
      throw new Error("Invalid or duplicate pilot case category.");
    }
    categories.add(item.category);
    const allowedTarget = item.target_path === "index.html" || item.target_path.startsWith("tests/fixtures/qwen-skill-pilot/");
    const allowedSource = item.source_path === "index.html" || item.source_path.startsWith("tests/fixtures/qwen-skill-pilot/");
    const allowedAcceptance = item.acceptance_test === "tests/agent-benchmark/time-ago.test.mjs" || item.acceptance_test.startsWith("tests/agent-benchmark/qwen-skill-pilot/");
    if (!allowedTarget || !allowedSource || !allowedAcceptance ||
        item.expected_changed_paths.length !== 1 || item.expected_changed_paths[0] !== item.target_path ||
        typeof item.task !== "string" || item.task.length > 2000 ||
        !existsSync(item.source_path) || !existsSync(item.acceptance_test)) {
      throw new Error("Pilot case escapes its one-file synthetic scope.");
    }
  }
  if (categories.size !== ALLOWED_CATEGORIES.size) throw new Error("Qwen pilot category coverage is incomplete.");
  return manifest;
}

export function assertExpectedPatchPaths(paths, expectedPath) {
  if (!Array.isArray(paths) || typeof expectedPath !== "string") {
    throw new Error("Pilot patch path check requires an expected path and a path list.");
  }
  const actual = [...new Set(paths.filter((path) => typeof path === "string" && path.length > 0))].sort();
  if (actual.length !== 1 || actual[0] !== expectedPath) {
    throw new Error("Qwen patch changed files outside its one-file synthetic scope.");
  }
  return actual;
}

export function classifyRunnerError(error) {
  if (!error || typeof error !== "object") return { code: "runner_error", exit_code: null };
  if (error.code === "ETIMEDOUT" || error.killed === true) {
    return { code: "timeout", exit_code: Number.isInteger(error.status) ? error.status : null };
  }
  if (error.code === "ENOENT") return { code: "spawn_failed", exit_code: null };
  if (Number.isInteger(error.status)) return { code: "runner_exit", exit_code: error.status };
  if (typeof error.signal === "string") return { code: "runner_signal", exit_code: null };
  return { code: "runner_error", exit_code: null };
}

const MODEL_DIAGNOSTICS = new Set([
  "model_timeout", "http_429", "http_4xx", "http_5xx", "http_other",
  "invalid_model_json", "invalid_model_schema", "response_interrupted",
  "response_too_large", "transport_error", "model_error_unclassified",
]);

// Read only the terminal error produced by askModel. Never return log text.
export function classifyModelLogDiagnostic(log) {
  if (typeof log !== "string") return null;
  const marker = "Local model failed to return a schema-complete JSON object after one retry:";
  const index = log.lastIndexOf(marker);
  if (index < 0) return null;
  const tail = log.slice(index + marker.length, index + marker.length + 500);
  if (/timed out/i.test(tail)) return "model_timeout";
  const status = tail.match(/Local inference failed with HTTP (\d{3})\b/i)?.[1];
  if (status) {
    if (status === "429") return "http_429";
    if (status.startsWith("4")) return "http_4xx";
    if (status.startsWith("5")) return "http_5xx";
    return "http_other";
  }
  if (/missing required fields|must be a JSON object/i.test(tail)) return "invalid_model_schema";
  if (/did not return a valid JSON object|non-text response|returned invalid JSON/i.test(tail)) return "invalid_model_json";
  if (/response was interrupted/i.test(tail)) return "response_interrupted";
  if (/exceeded the 8 MiB limit/i.test(tail)) return "response_too_large";
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|ENOTFOUND|socket hang up/i.test(tail)) return "transport_error";
  return "model_error_unclassified";
}

export function summarizeComparison(rows) {
  if (!Array.isArray(rows) || rows.length < 2) throw new Error("At least one before/after pair is required.");
  const manifest = loadPilotManifest();
  const validCaseIds = new Set(manifest.cases.map((item) => item.id));
  const grouped = new Map();
  for (const row of rows) {
    if (!row || !["baseline", "candidate"].includes(row.variant) || !validCaseIds.has(row.case_id) ||
        typeof row.patch_available !== "boolean" || typeof row.qa_passed !== "boolean" ||
        typeof row.task_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(row.task_sha256) ||
        typeof row.elapsed_seconds !== "number" || !Number.isFinite(row.elapsed_seconds) || row.elapsed_seconds < 0 ||
        !Number.isInteger(row.model_retry_attempts) || row.model_retry_attempts < 0 ||
        !Number.isInteger(row.codex_interventions) || row.codex_interventions < 0 ||
        (row.model_error_code != null && !MODEL_DIAGNOSTICS.has(row.model_error_code)) ||
        (row.qa_passed && !row.patch_available) || row.model !== manifest.model ||
        row.revision !== (row.variant === "baseline" ? manifest.baseline_revision : manifest.candidate_revision)) {
      throw new Error("Pilot result row is invalid or missing measured fields.");
    }
    const key = row.case_id;
    const pair = grouped.get(key) || {};
    if (pair[row.variant]) throw new Error("Duplicate result row for one case and variant.");
    pair[row.variant] = row;
    grouped.set(key, pair);
  }
  const comparisons = [...grouped].map(([caseId, pair]) => {
    if (!pair.baseline || !pair.candidate) throw new Error("Every case requires a baseline and candidate result.");
    if (pair.baseline.model !== pair.candidate.model || pair.baseline.task_sha256 !== pair.candidate.task_sha256) {
      throw new Error("Before/after rows must use the same model and exact task.");
    }
    return {
      case_id: caseId,
      baseline: pair.baseline,
      candidate: pair.candidate,
      qa_delta: Number(pair.candidate.qa_passed) - Number(pair.baseline.qa_passed),
      time_delta_seconds: pair.candidate.elapsed_seconds - pair.baseline.elapsed_seconds,
      retry_delta: pair.candidate.model_retry_attempts - pair.baseline.model_retry_attempts,
      codex_interventions: {
        baseline: pair.baseline.codex_interventions,
        candidate: pair.candidate.codex_interventions,
      },
    };
  });
  const total = comparisons.length;
  const baselinePassed = comparisons.filter((item) => item.baseline.qa_passed).length;
  const candidatePassed = comparisons.filter((item) => item.candidate.qa_passed).length;
  return {
    cases: total,
    complete: total === manifest.cases.length,
    remaining_cases: manifest.cases.length - total,
    baseline_success_rate: baselinePassed / total,
    candidate_success_rate: candidatePassed / total,
    baseline_errors: total - baselinePassed,
    candidate_errors: total - candidatePassed,
    mean_baseline_seconds: comparisons.reduce((sum, item) => sum + item.baseline.elapsed_seconds, 0) / total,
    mean_candidate_seconds: comparisons.reduce((sum, item) => sum + item.candidate.elapsed_seconds, 0) / total,
    mean_baseline_retries: comparisons.reduce((sum, item) => sum + item.baseline.model_retry_attempts, 0) / total,
    mean_candidate_retries: comparisons.reduce((sum, item) => sum + item.candidate.model_retry_attempts, 0) / total,
    baseline_codex_interventions: comparisons.reduce((sum, item) => sum + item.baseline.codex_interventions, 0),
    candidate_codex_interventions: comparisons.reduce((sum, item) => sum + item.candidate.codex_interventions, 0),
    comparisons,
  };
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--list") {
    process.stdout.write(JSON.stringify(loadPilotManifest().cases.map(({ id, category, title }) => ({ id, category, title }))) + "\n");
  } else if (args[0] === "--case" && args[1]) {
    const item = loadPilotManifest().cases.find((entry) => entry.id === args[1]);
    if (!item) throw new Error("Unknown Qwen pilot case.");
    process.stdout.write(JSON.stringify(item) + "\n");
  } else if (args[0] === "--case-task-b64" && args[1]) {
    const item = loadPilotManifest().cases.find((entry) => entry.id === args[1]);
    if (!item) throw new Error("Unknown Qwen pilot case.");
    process.stdout.write(Buffer.from(item.task, "utf8").toString("base64") + "\n");
  } else if (args[0] === "--score" && args[1]) {
    const rows = args.slice(1).flatMap((path) => {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(parsed)) throw new Error("Each pilot result file must contain an array of paired rows.");
      return parsed;
    });
    process.stdout.write(JSON.stringify(summarizeComparison(rows), null, 2) + "\n");
  } else if (args.length === 0) {
    loadPilotManifest();
    process.stdout.write("Qwen skill pilot manifest is valid.\n");
  } else {
    throw new Error("Usage: node scripts/fam-qwen-skill-pilot.mjs [--list|--case ID|--case-task-b64 ID|--score RESULTS.json]");
  }
}
