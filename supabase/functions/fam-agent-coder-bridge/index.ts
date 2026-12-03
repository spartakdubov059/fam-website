const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const WORKER_TOKEN = Deno.env.get("FAM_AGENT_WORKER_TOKEN") ?? "";
const INTEGRATOR_TOKEN = Deno.env.get("FAM_AGENT_INTEGRATOR_TOKEN") ?? "";

function readDefaultKey(variable: string): string {
  const raw = Deno.env.get(variable) ?? "";
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.default === "string") return parsed.default;
  } catch {
    // Legacy service-role JWT.
  }
  return raw;
}

const SUPABASE_SECRET_KEY =
  readDefaultKey("SUPABASE_SECRET_KEYS") ||
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  Deno.env.get("SUPABASE_SECRET_KEY") ||
  "";
const LEGACY_SECRET_IS_JWT = SUPABASE_SECRET_KEY.startsWith("eyJ");
const WORKER_ID = "fam-agent-qwen-coder-v1";
const INTEGRATOR_ID = "fam-agent-integrator-v1";
const MAX_BODY_BYTES = 2048;
const EVENT_CODES = new Set([
  "js_runtime", "unhandled_rejection", "supabase_sdk_unavailable",
  "listings_load_failed", "notifications_load_failed",
  "database_request_failed", "auth_backend_failed",
  "ci_workflow_failure", "worker_queue_failure", "worker_expired_lease",
  "qwen_repeated_failure", "qwen_stuck_run", "synthetic_ci_workflow_failure",
]);
const PAGE_AREAS = new Set(["auth", "listings", "notifications", "database", "other", "agent_infrastructure"]);
const INSPECTOR_SIGNALS = new Set([
  "ci_workflow_failure", "worker_queue_failure", "worker_expired_lease",
  "qwen_repeated_failure", "qwen_stuck_run", "synthetic_ci_workflow_failure",
]);
const LEGAL_ARCHIVE_ACTIONS = new Set([
  "legal_evidence_summary", "legal_evidence_baseline", "legal_evidence_append",
  "legal_draft_summary", "legal_draft_baseline", "legal_draft_append",
]);

function json(body: Record<string, unknown>, status = 200, diagnosticId = crypto.randomUUID()): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-FAM-Diagnostic-Id": diagnosticId,
    },
  });
}

async function sameSecret(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left[i] ^ right[i];
  return difference === 0;
}

function adminHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: SUPABASE_SECRET_KEY,
    "Content-Type": "application/json",
  };
  if (LEGACY_SECRET_IS_JWT) headers.Authorization = "Bearer " + SUPABASE_SECRET_KEY;
  return headers;
}

async function rpc(name: string, body: Record<string, unknown>): Promise<any> {
  const response = await fetch(SUPABASE_URL + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: adminHeaders(),
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any = null;
  if (raw) {
    try { data = JSON.parse(raw); } catch { data = null; }
  }
  if (!response.ok) {
    const error = new Error("rpc_failed");
    Object.assign(error, { code: "rpc_http_error", httpStatus: response.status, rpc: name });
    throw error;
  }
  return data;
}

Deno.serve(async (req: Request) => {
  const diagnosticId = crypto.randomUUID();
  if (req.method !== "POST") return json({ ok: false, error_code: "method_not_allowed", stage: "request" , diagnostic_id: diagnosticId }, 405, diagnosticId);
  if (req.headers.get("origin")) return json({ ok: false, error_code: "origin_not_allowed", stage: "request", diagnostic_id: diagnosticId }, 403, diagnosticId);
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    return json({ ok: false, error_code: "bridge_not_configured", stage: "configuration", diagnostic_id: diagnosticId }, 503, diagnosticId);
  }

  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return json({ ok: false, error_code: "request_too_large", stage: "request_validation", diagnostic_id: diagnosticId }, 413, diagnosticId);
  }

  let body: any;
  try {
    const raw = await req.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return json({ ok: false, error_code: "request_too_large", stage: "request_validation", diagnostic_id: diagnosticId }, 413, diagnosticId);
    }
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return json({ ok: false, error_code: "invalid_json", stage: "request_parse", diagnostic_id: diagnosticId }, 400, diagnosticId);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error_code: "invalid_body", stage: "request_validation", diagnostic_id: diagnosticId }, 400, diagnosticId);
  }
  const integratorAction = body.action === "resolve" || LEGAL_ARCHIVE_ACTIONS.has(body.action);
  const expectedToken = integratorAction ? INTEGRATOR_TOKEN : WORKER_TOKEN;
  if (!expectedToken || (integratorAction && expectedToken === WORKER_TOKEN) ||
      !await sameSecret(req.headers.get("x-fam-agent-token") ?? "", expectedToken)) {
    return json({ ok: false, error_code: "unauthorized", stage: "authentication", diagnostic_id: diagnosticId }, 401, diagnosticId);
  }

  try {
    if (
      body.action === "inspector_enqueue" && Object.keys(body).length === 4 &&
      INSPECTOR_SIGNALS.has(body.signal_code) &&
      typeof body.event_id === "string" && /^[a-z0-9:_-]{3,100}$/.test(body.event_id) &&
      Number.isSafeInteger(body.occurrences) && body.occurrences >= 1 && body.occurrences <= 1000
    ) {
      const result = await rpc("enqueue_fam_agent_inspector_task", {
        p_signal_code: body.signal_code,
        p_event_id: body.event_id,
        p_occurrences: body.occurrences,
      });
      if (!result || typeof result !== "object" || result.ok !== true || typeof result.task_created !== "boolean") {
        return json({ ok: false, error_code: "invalid_inspector_enqueue_result", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({
        ok: true,
        task_created: result.task_created,
        reason: typeof result.reason === "string" ? result.reason : "unknown",
        ...(typeof result.task_id === "string" ? { task_id: result.task_id } : {}),
        diagnostic_id: diagnosticId,
      }, 200, diagnosticId);
    }

    // Read-only control tower link: no task IDs, descriptions or user information.
    if (body.action === "health" && Object.keys(body).length === 1) {
      const stats = await rpc("get_fam_agent_queue_health", {});
      const fields = [
        "queued", "claimed", "in_progress", "failed_last_24h",
        "expired_leases", "oldest_queued_minutes",
      ] as const;
      if (!stats || typeof stats !== "object" || Array.isArray(stats)) {
        return json({ ok: false, error: "invalid_queue_health" }, 502);
      }
      const safe: Record<string, number> = {};
      for (const key of fields) {
        const value = stats[key];
        if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
          return json({ ok: false, error: "invalid_queue_health" }, 502);
        }
        safe[key] = value;
      }
      return json({ ok: true, queue: safe, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "metrics" && Object.keys(body).length === 1) {
      const metrics = await rpc("get_fam_agent_task_metrics", {});
      const allowedAgents = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth"]);
      const allowedStatuses = new Set(["queued", "claimed", "in_progress", "blocked", "completed", "failed", "cancelled"]);
      if (!Array.isArray(metrics) || metrics.length > 49 || metrics.some((row) =>
        !row || !allowedAgents.has(row.agent_key) || !allowedStatuses.has(row.status) ||
        !Number.isSafeInteger(Number(row.count)) || Number(row.count) < 0 || Number(row.count) > 10_000_000
      )) return json({ ok: false, error: "invalid_task_metrics" }, 502);
      const safe = metrics.map((row) => ({ agent_key: row.agent_key, status: row.status, count: Number(row.count) }));
      return json({ ok: true, metrics: safe, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "development_advisor_metrics" && Object.keys(body).length === 1) {
      const snapshots = await rpc("get_fam_development_advisor_snapshots", { p_days: 7 });
      const listingBands = new Set(["unknown", "suppressed", "5_9", "10_24", "25_plus"]);
      const ideaBands = new Set(["unknown", "none", "suppressed", "5_9", "10_24", "25_plus"]);
      if (!Array.isArray(snapshots) || snapshots.length > 7 || snapshots.some((row) =>
        !row || typeof row.report_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.report_date) ||
        typeof row.generated_at !== "string" || !Number.isFinite(Date.parse(row.generated_at)) ||
        !listingBands.has(row.active_listings_band) ||
        !listingBands.has(row.new_listings_24h_band) ||
        !ideaBands.has(row.pending_council_ideas_band)
      )) return json({ ok: false, error: "invalid_development_advisor_metrics" }, 502);
      const safe = snapshots.map((row) => ({
        report_date: row.report_date,
        generated_at: row.generated_at,
        active_listings_band: row.active_listings_band,
        new_listings_24h_band: row.new_listings_24h_band,
        pending_council_ideas_band: row.pending_council_ideas_band,
      }));
      return json({ ok: true, snapshots: safe, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "moderation_metrics" && Object.keys(body).length === 1) {
      const summaries = await rpc("get_fam_moderation_aggregate_summary", {});
      const categories = new Set([
        "targeted_harassment", "hate_or_discrimination", "threat_or_intimidation",
        "negative_personal_call", "spam_or_repeated_abuse", "unsafe_image",
        "personal_data_in_image", "unclear_safety_signal",
      ]);
      const severities = new Set(["medium", "high"]);
      const buckets = new Set(["5_9", "10_24", "25_plus"]);
      const totalBuckets = new Set(["none", "suppressed", "5_9", "10_24", "25_plus"]);
      if (!Array.isArray(summaries) || summaries.length !== 1) {
        return json({ ok: false, error: "invalid_moderation_summary" }, 502);
      }
      const row = summaries[0];
      if (!row || Object.keys(row).length !== 3 ||
          typeof row.generated_at !== "string" || !Number.isFinite(Date.parse(row.generated_at)) ||
          !totalBuckets.has(row.total_bucket) || !Array.isArray(row.categories) || row.categories.length > 16 ||
          row.categories.some((item) => !item || Object.keys(item).length !== 3 ||
            !categories.has(item.category) || !severities.has(item.severity) || !buckets.has(item.count_bucket))) {
        return json({ ok: false, error: "invalid_moderation_summary" }, 502);
      }
      const seen = new Set(row.categories.map((item) => item.category + ":" + item.severity));
      if (seen.size !== row.categories.length ||
          (["none", "suppressed"].includes(row.total_bucket) && row.categories.length > 0)) {
        return json({ ok: false, error: "invalid_moderation_summary" }, 502);
      }
      return json({
        ok: true,
        summary: {
          generated_at: row.generated_at,
          total_bucket: row.total_bucket,
          categories: row.categories.map((item) => ({
            category: item.category,
            severity: item.severity,
            count_bucket: item.count_bucket,
          })),
        },
        diagnostic_id: diagnosticId,
      }, 200, diagnosticId);
    }

    if (body.action === "legal_evidence_summary" && Object.keys(body).length === 1) {
      const observations = await rpc("get_fam_legal_evidence_summary", {});
      const scopes = new Set(["FAM_CURRENT", "FAM_RU"]);
      const statuses = new Set(["not_assessed", "source_checked", "change_detected", "source_unavailable"]);
      if (!Array.isArray(observations) || observations.length !== 2 || observations.some((row) =>
        !row || Object.keys(row).length !== 4 || !scopes.has(row.scope) || !statuses.has(row.latest_status) ||
        (row.latest_checked_at !== null &&
          (typeof row.latest_checked_at !== "string" || !Number.isFinite(Date.parse(row.latest_checked_at)))) ||
        !Number.isSafeInteger(row.observations_30d) || row.observations_30d < 0 || row.observations_30d > 100_000 ||
        (row.latest_status === "not_assessed" && (row.latest_checked_at !== null || row.observations_30d !== 0)) ||
        (row.latest_status !== "not_assessed" && (row.latest_checked_at === null || row.observations_30d < 1))
      ) || new Set(observations.map((row) => row.scope)).size !== 2) {
        return json({ ok: false, error_code: "invalid_legal_evidence_summary", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({
        ok: true,
        scopes: observations.map((row) => ({
          scope: row.scope,
          latest_checked_at: row.latest_checked_at,
          latest_status: row.latest_status,
          observations_30d: row.observations_30d,
        })),
        diagnostic_id: diagnosticId,
      }, 200, diagnosticId);
    }

    if (body.action === "legal_evidence_baseline" && Object.keys(body).length === 2 &&
        ["FAM_CURRENT", "FAM_RU"].includes(body.scope)) {
      const rows = await rpc("get_fam_legal_evidence_source_baseline", { p_scope: body.scope });
      if (!Array.isArray(rows) || rows.length > 1 || rows.some((row) =>
        !row || Object.keys(row).length !== 4 || row.source_url !== "https://minjust.gov.ru/ru/documents/" ||
        typeof row.document_id !== "string" || !/^snapshot-[0-9a-f]{64}$/.test(row.document_id) ||
        typeof row.document_sha256 !== "string" || row.document_id !== "snapshot-" + row.document_sha256 ||
        typeof row.checked_at !== "string" || !Number.isFinite(Date.parse(row.checked_at)))) {
        return json({ ok: false, error_code: "invalid_legal_evidence_baseline", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, baseline: rows[0] ?? null, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "legal_evidence_append" && Object.keys(body).length === 9 &&
        ["FAM_CURRENT", "FAM_RU"].includes(body.scope) &&
        typeof body.revision === "string" && /^[0-9a-fA-F]{40}$/.test(body.revision) &&
        body.criterion_id === "official_source_review" &&
        body.source_id === "minjust_document_catalog" &&
        body.source_url === "https://minjust.gov.ru/ru/documents/" &&
        ["source_checked", "change_detected", "source_unavailable"].includes(body.status) &&
        typeof body.document_id === "string" && typeof body.document_sha256 === "string" &&
        ((body.status === "source_unavailable" && body.document_id === "" && body.document_sha256 === "") ||
          (body.status !== "source_unavailable" && /^snapshot-[0-9a-f]{64}$/.test(body.document_id) &&
            /^[0-9a-f]{64}$/.test(body.document_sha256) && body.document_id === "snapshot-" + body.document_sha256))) {
      const rows = await rpc("append_fam_legal_evidence_observation", {
        p_scope: body.scope,
        p_revision: body.revision,
        p_criterion_id: body.criterion_id,
        p_source_id: body.source_id,
        p_source_url: body.source_url,
        p_status: body.status,
        p_document_id: body.document_id,
        p_document_sha256: body.document_sha256,
      });
      if (!Array.isArray(rows) || rows.length !== 1 ||
          !rows[0] || Object.keys(rows[0]).length !== 4 ||
          typeof rows[0].record_id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rows[0].record_id) ||
          typeof rows[0].inserted !== "boolean" || rows[0].status !== body.status ||
          rows[0].decision !== "pending_human_review") {
        return json({ ok: false, error_code: "invalid_legal_evidence_append", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, inserted: rows[0].inserted, status: rows[0].status,
        decision: rows[0].decision, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "legal_draft_baseline" && Object.keys(body).length === 2 &&
        ["FAM_CURRENT", "FAM_RU"].includes(body.scope)) {
      const rows = await rpc("get_fam_legal_draft_baseline", { p_scope: body.scope });
      if (!Array.isArray(rows) || rows.length > 1 || rows.some((row) =>
        !row || Object.keys(row).length !== 3 || typeof row.document_id !== "string" ||
        !/^snapshot-[0-9a-f]{64}$/.test(row.document_id) || typeof row.document_sha256 !== "string" ||
        row.document_id !== "snapshot-" + row.document_sha256 || typeof row.checked_at !== "string" ||
        !Number.isFinite(Date.parse(row.checked_at)))) {
        return json({ ok: false, error_code: "invalid_legal_draft_baseline", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, baseline: rows[0] ?? null, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "legal_draft_append" && Object.keys(body).length === 9 &&
        ["FAM_CURRENT", "FAM_RU"].includes(body.scope) &&
        typeof body.revision === "string" && /^[0-9a-fA-F]{40}$/.test(body.revision) &&
        body.criterion_id === "official_source_review" && body.source_id === "regulation_draft_catalog" &&
        body.source_url === "https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department" &&
        ["source_checked", "change_detected", "source_unavailable"].includes(body.status) &&
        typeof body.document_id === "string" && typeof body.document_sha256 === "string" &&
        ((body.status === "source_unavailable" && body.document_id === "" && body.document_sha256 === "") ||
          (body.status !== "source_unavailable" && /^snapshot-[0-9a-f]{64}$/.test(body.document_id) &&
            /^[0-9a-f]{64}$/.test(body.document_sha256) && body.document_id === "snapshot-" + body.document_sha256))) {
      const rows = await rpc("append_fam_legal_draft_observation", {
        p_scope: body.scope, p_revision: body.revision, p_status: body.status,
        p_document_id: body.document_id, p_document_sha256: body.document_sha256,
      });
      if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || Object.keys(rows[0]).length !== 4 ||
          typeof rows[0].record_id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rows[0].record_id) ||
          typeof rows[0].inserted !== "boolean" || rows[0].status !== body.status || rows[0].decision !== "pending_human_review") {
        return json({ ok: false, error_code: "invalid_legal_draft_append", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, inserted: rows[0].inserted, status: rows[0].status,
        decision: rows[0].decision, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "legal_draft_summary" && Object.keys(body).length === 1) {
      const rows = await rpc("get_fam_legal_draft_summary", {});
      if (!Array.isArray(rows) || rows.length !== 2 || rows.some((row) =>
        !row || Object.keys(row).length !== 4 || !["FAM_CURRENT", "FAM_RU"].includes(row.scope) ||
        (row.latest_checked_at !== null && (typeof row.latest_checked_at !== "string" || !Number.isFinite(Date.parse(row.latest_checked_at)))) ||
        !["not_assessed", "source_checked", "change_detected", "source_unavailable"].includes(row.latest_status) ||
        !Number.isSafeInteger(row.pending_changes) || row.pending_changes < 0 || row.pending_changes > 100_000) ||
        new Set(rows.map((row) => row.scope)).size !== 2) {
        return json({ ok: false, error_code: "invalid_legal_draft_summary", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, scopes: rows, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "claim" && Object.keys(body).length === 1) {
      const tasks = await rpc("claim_fam_agent_coder_tasks", {
        p_worker_id: WORKER_ID,
        p_limit: 1,
        p_lease_seconds: 7200,
      });
      if (!Array.isArray(tasks) || tasks.length > 1) {
        return json({ ok: false, error: "invalid_queue_response" }, 502);
      }
      if (tasks.length === 0) return json({ ok: true, task: null, diagnostic_id: diagnosticId }, 200, diagnosticId);
      const task = tasks[0];
      if (
        typeof task?.id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(task.id) ||
        !["audit_frontend_runtime", "audit_client_resilience", "audit_accessibility", "audit_agent_infrastructure"].includes(task.task_key) ||
        !EVENT_CODES.has(task.event_code) ||
        !PAGE_AREAS.has(task.page_area) ||
        !Number.isInteger(task.occurrences) ||
        task.occurrences < 0 ||
        task.occurrences > 1000 ||
        (task.task_key === "audit_agent_infrastructure" && (task.page_area !== "agent_infrastructure" || !INSPECTOR_SIGNALS.has(task.event_code) || task.occurrences < 1)) ||
        (task.task_key !== "audit_agent_infrastructure" && task.page_area === "agent_infrastructure")
      ) {
        return json({ ok: false, error: "invalid_task_shape" }, 502);
      }
      return json({
        ok: true,
        diagnostic_id: diagnosticId,
        task: {
          id: task.id,
          task_key: task.task_key,
          event_code: task.event_code,
          page_area: task.page_area,
          occurrences: task.occurrences,
        },
      });
    }

    if (
      body.action === "start" &&
      Object.keys(body).length === 2 &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id)
    ) {
      const started = await rpc("start_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: WORKER_ID,
        p_lease_seconds: 1800,
      });
      return json({ ok: true, started: started === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "heartbeat" &&
      Object.keys(body).length === 2 &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id)
    ) {
      const renewed = await rpc("heartbeat_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: WORKER_ID,
        p_lease_seconds: 1800,
      });
      return json({ ok: true, renewed: renewed === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "advance" &&
      (Object.keys(body).length === 3 || Object.keys(body).length === 4) &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      ["model_generated", "qa_passed", "pr_created", "pr_ci_failed", "pr_creation_failed", "qa_failed", "qa_unavailable", "model_no_patch", "model_failed", "model_blocked"].includes(body.stage) &&
      ((["pr_created", "pr_ci_failed"].includes(body.stage) && Number.isSafeInteger(body.pr_number) && body.pr_number > 0 && body.pr_number < 100_000_000) ||
       (!["pr_created", "pr_ci_failed"].includes(body.stage) && body.pr_number === undefined))
    ) {
      const advanced = await rpc("advance_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: WORKER_ID,
        p_stage: body.stage,
        p_pr_number: body.pr_number ?? null,
      });
      return json({ ok: true, advanced: advanced === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "resolve" &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      ["owner_approved", "merged", "postmerge_verified", "postmerge_failed", "pr_closed_unmerged"].includes(body.stage) &&
      Number.isSafeInteger(body.pr_number) && body.pr_number > 0 && body.pr_number < 100_000_000 &&
      typeof body.head_sha === "string" && /^[0-9a-f]{40}$/i.test(body.head_sha) &&
      ((["merged", "postmerge_verified", "postmerge_failed"].includes(body.stage) &&
        typeof body.merge_commit_sha === "string" && /^[0-9a-f]{40}$/i.test(body.merge_commit_sha)) ||
       (!["merged", "postmerge_verified", "postmerge_failed"].includes(body.stage) &&
        body.merge_commit_sha === undefined))
    ) {
      const keyCount = Object.keys(body).length;
      if (keyCount !== (body.merge_commit_sha === undefined ? 5 : 6)) {
        return json({ ok: false, error_code: "invalid_action", stage: "action_validation", diagnostic_id: diagnosticId }, 400, diagnosticId);
      }
      const resolved = await rpc("resolve_fam_agent_coder_lifecycle", {
        p_task_id: body.task_id,
        p_worker_id: INTEGRATOR_ID,
        p_stage: body.stage,
        p_pr_number: body.pr_number,
        p_head_sha: body.head_sha,
        p_merge_commit_sha: body.merge_commit_sha ?? null,
      });
      return json({ ok: true, resolved: resolved === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "finish" &&
      Object.keys(body).length === 3 &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      ["model_no_patch", "model_failed", "model_blocked"].includes(body.result_code)
    ) {
      const saved = await rpc("finish_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: WORKER_ID,
        p_result_code: body.result_code,
      });
      return json({ ok: true, saved: saved === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    console.warn("fam_agent_coder_bridge_rejected", JSON.stringify({ diagnostic_id: diagnosticId, stage: "action_validation", error_code: "invalid_action", action: typeof body.action === "string" ? body.action : "invalid", field_count: Object.keys(body).length }));
    return json({ ok: false, error_code: "invalid_action", stage: "action_validation", diagnostic_id: diagnosticId }, 400, diagnosticId);
  } catch (error) {
    const safeError = error as { code?: string; httpStatus?: number; rpc?: string };
    const errorCode = safeError?.code === "rpc_http_error" ? "rpc_http_error" : "bridge_execution_failed";
    const stage = safeError?.rpc === "finish_fam_agent_coder_task" ? "finish_rpc" : "rpc_or_action";
    console.error("fam_agent_coder_bridge_failed", JSON.stringify({ diagnostic_id: diagnosticId, stage, error_code: errorCode, http_status: Number.isInteger(safeError?.httpStatus) ? safeError.httpStatus : null, rpc: typeof safeError?.rpc === "string" ? safeError.rpc : null }));
    return json({ ok: false, error_code: errorCode, stage, diagnostic_id: diagnosticId }, 500, diagnosticId);
  }
});
