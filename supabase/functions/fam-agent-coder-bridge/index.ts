import { readBoundedRequest } from "../_shared/fam-bounded-request.mjs";
import { validateTechnicalHealth } from "../_shared/fam-technical-health.mjs";
import { authorizeBridgeAction } from "../_shared/fam-bridge-authorization.mjs";
import { ownerTemplateForCanonical } from "../fam-owner-task-intake/owner-code-templates.mjs";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const WORKER_TOKEN = Deno.env.get("FAM_AGENT_WORKER_TOKEN") ?? "";
const QA_TOKEN = Deno.env.get("FAM_AGENT_QA_TOKEN") ?? "";
const GOVERNANCE_TOKEN = Deno.env.get("FAM_AGENT_GOVERNANCE_TOKEN") ?? "";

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
const WORKER_ID_RE = /^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$/;
const MAX_BODY_BYTES = 2048;
// Only the authenticated worker's public legal index may need a larger body.
const MAX_LEGAL_BODY_BYTES = 48 * 1024;
const EVENT_CODES = new Set([
  "js_runtime", "unhandled_rejection", "supabase_sdk_unavailable",
  "listings_load_failed", "notifications_load_failed",
  "database_request_failed", "auth_backend_failed",
  "ci_workflow_failure", "worker_queue_failure", "worker_expired_lease",
  "qwen_repeated_failure", "qwen_stuck_run", "technical_health_failure", "synthetic_ci_workflow_failure", "owner_request",
]);
const PAGE_AREAS = new Set(["auth", "listings", "notifications", "database", "other", "agent_infrastructure"]);
const INSPECTOR_SIGNALS = new Set([
  "ci_workflow_failure", "worker_queue_failure", "worker_expired_lease",
  "qwen_repeated_failure", "qwen_stuck_run", "technical_health_failure", "synthetic_ci_workflow_failure",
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
    method: "POST", redirect: "error",
    headers: adminHeaders(),
    signal: AbortSignal.timeout(10_000),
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
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !WORKER_TOKEN) {
    return json({ ok: false, error_code: "bridge_not_configured", stage: "configuration", diagnostic_id: diagnosticId }, 503, diagnosticId);
  }
  const providedToken = req.headers.get("x-fam-agent-token") ?? "";
  const workerAuthenticated = await sameSecret(providedToken, WORKER_TOKEN);
  const qaAuthenticated = await sameSecret(providedToken, QA_TOKEN);
  const governanceAuthenticated = await sameSecret(providedToken, GOVERNANCE_TOKEN);
  // A shared value would give the worker QA authority. Fail closed on that
  // configuration while preserving worker operations until QA is configured.
  const distinctQaToken = Boolean(QA_TOKEN) && !await sameSecret(QA_TOKEN, WORKER_TOKEN) &&
    !await sameSecret(QA_TOKEN, GOVERNANCE_TOKEN);
  const distinctGovernanceToken = Boolean(GOVERNANCE_TOKEN) &&
    !await sameSecret(GOVERNANCE_TOKEN, WORKER_TOKEN) && !await sameSecret(GOVERNANCE_TOKEN, QA_TOKEN);
  if (!workerAuthenticated && !(qaAuthenticated && distinctQaToken) &&
      !(governanceAuthenticated && distinctGovernanceToken)) {
    return json({ ok: false, error_code: "unauthorized", stage: "authentication", diagnostic_id: diagnosticId }, 401, diagnosticId);
  }

  const bodyLimit = workerAuthenticated ? MAX_LEGAL_BODY_BYTES : MAX_BODY_BYTES;
  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > bodyLimit) {
    return json({ ok: false, error_code: "request_too_large", stage: "request_validation", diagnostic_id: diagnosticId }, 413, diagnosticId);
  }

  let body: any;
  let bodyBytes = 0;
  try {
    const bounded = await readBoundedRequest(req, bodyLimit);
    if (!bounded.ok) {
      return json({ ok: false, error_code: bounded.code, stage: "request_validation", diagnostic_id: diagnosticId },
        bounded.code === "request_too_large" ? 413 : 400, diagnosticId);
    }
    bodyBytes = new TextEncoder().encode(bounded.text).byteLength;
    body = bounded.text ? JSON.parse(bounded.text) : {};
  } catch {
    if (bodyBytes > MAX_BODY_BYTES) {
      return json({ ok: false, error_code: "request_too_large", stage: "request_validation", diagnostic_id: diagnosticId }, 413, diagnosticId);
    }
    return json({ ok: false, error_code: "invalid_json", stage: "request_parse", diagnostic_id: diagnosticId }, 400, diagnosticId);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ ok: false, error_code: "invalid_body", stage: "request_validation", diagnostic_id: diagnosticId }, 400, diagnosticId);
  }
  if (bodyBytes > MAX_BODY_BYTES && body.action !== "legal_publication_observation") {
    return json({ ok: false, error_code: "request_too_large", stage: "request_validation", diagnostic_id: diagnosticId }, 413, diagnosticId);
  }

  if (!authorizeBridgeAction(body, { workerAuthenticated, qaAuthenticated, distinctQaToken,
    governanceAuthenticated, distinctGovernanceToken })) {
    return json({ ok: false, error_code: "role_not_authorized", stage: "authorization", diagnostic_id: diagnosticId }, 403, diagnosticId);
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

    // A one-use, bounded dispatch reservation; no task content leaves the database.
    if (body.action === "reserve_inspector_dispatch" && Object.keys(body).length === 1) {
      const reserved = await rpc("reserve_fam_inspector_dispatch", {});
      if (typeof reserved !== "boolean") {
        return json({ ok: false, error_code: "invalid_dispatch_reservation", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, reserved, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "verified_memory" && Object.keys(body).length === 1) {
      const rows = await rpc("get_fam_verified_agent_memory", {});
      const tasks = new Set(["audit_frontend_runtime","audit_client_resilience","audit_accessibility","audit_agent_infrastructure","owner_code_request"]);
      const outcomes = new Set(["qa_passed","qa_failed","postmerge_verified"]);
      if (!Array.isArray(rows) || rows.length > tasks.size * outcomes.size ||
          rows.some(r => !r || !tasks.has(r.task_key) || !outcomes.has(r.outcome) ||
            !Number.isSafeInteger(r.task_count) || r.task_count < 1 || r.task_count > 10000) ||
          new Set(rows.map(r => r.task_key + ":" + r.outcome)).size !== rows.length) {
        return json({ ok: false, error_code: "invalid_verified_memory", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, rows: rows.map(r => ({ task_key: r.task_key, outcome: r.outcome, task_count: r.task_count })), diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "technical_health" && Object.keys(body).length === 1) {
      const health = await rpc("get_fam_technical_health_observation", {});
      try {
        return json({ ok: true, health: validateTechnicalHealth(health), diagnostic_id: diagnosticId }, 200, diagnosticId);
      } catch {
        return json({ ok: false, error_code: "invalid_technical_health", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
    }

    if (body.action === "worker_execution_health" && Object.keys(body).length === 1) {
      const health = await rpc("get_fam_worker_execution_health", {});
      if (!health || Object.keys(health).length !== 3 ||
        !["warming", "healthy", "partial", "stale", "unknown"].includes(health.state) ||
        !Number.isSafeInteger(health.consecutive_failures) || health.consecutive_failures < 0 ||
        health.consecutive_failures > 1000 || typeof health.recent_failure !== "boolean") {
        return json({ ok: false, error_code: "invalid_worker_execution_health", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, health: { state: health.state, consecutive_failures: health.consecutive_failures,
        recent_failure: health.recent_failure }, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "staff_handoff_evidence" && Object.keys(body).length === 1) {
      const rows = await rpc("get_fam_staff_handoff_evidence", {});
      const required = ["orchestrator", "safety", "legal", "growth"];
      const roles = new Set([...required, "technical", "quality", "development_qa"]);
      if (!Array.isArray(rows) || ![required.length, required.length + 2, roles.size].includes(rows.length) ||
          (rows.length === required.length + 2 && !["technical", "quality"].every(role => rows.some(r => r?.role_key === role))) ||
          new Set(rows.map(r => r?.role_key)).size !== rows.length ||
          !required.every(role => rows.some(r => r?.role_key === role)) ||
          rows.some(r => !r || Object.keys(r).length !== 2 || !roles.has(r.role_key) ||
            (r.observed !== true && r.observed !== null))) {
        return json({ ok: false, error_code: "invalid_staff_handoff", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, rows: rows.map(r => ({ role_key: r.role_key, observed: r.observed })), diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "staff_deadlines" && Object.keys(body).length === 1) {
      const rows = await rpc("get_fam_staff_deadline_aggregates", {});
      const agents = new Set(["orchestrator","technical","database","moderation","safety","quality","growth"]);
      if (!Array.isArray(rows) || rows.length > agents.size || new Set(rows.map(r => r?.agent_key)).size !== rows.length ||
          rows.some(r => !r || !agents.has(r.agent_key) ||
            !Number.isSafeInteger(Number(r.overdue_queued)) || Number(r.overdue_queued) < 0 || Number(r.overdue_queued) > 10_000_000 ||
            !Number.isSafeInteger(Number(r.expired_leases)) || Number(r.expired_leases) < 0 || Number(r.expired_leases) > 10_000_000)) {
        return json({ ok: false, error_code: "invalid_staff_deadlines", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, rows: rows.map(r => ({ agent_key: r.agent_key,
        overdue_queued: Number(r.overdue_queued), expired_leases: Number(r.expired_leases) })), diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "legal_publication_dates" && Object.keys(body).length === 3 &&
      typeof body.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.from) &&
      typeof body.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.to)) {
      const rows = await rpc("list_fam_legal_observation_dates", { p_from: body.from, p_to: body.to });
      if (!Array.isArray(rows) || rows.length > 7 || new Set(rows.map(r => r?.publication_date)).size !== rows.length ||
          rows.some(r => !r || typeof r.publication_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.publication_date) ||
            r.publication_date < body.from || r.publication_date > body.to)) {
        return json({ ok: false, error_code: "invalid_legal_dates", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, dates: rows.map(r => r.publication_date), diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "legal_publication_observation" && Object.keys(body).length === 3 &&
      typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) &&
      Array.isArray(body.ids) && body.ids.length >= 1 && body.ids.length <= 2000 &&
      body.ids.every((id: unknown) => typeof id === "string" && /^[0-9]{16}$/.test(id) &&
        id.slice(4, 12) === body.date.replaceAll("-", "")) &&
      new Set(body.ids).size === body.ids.length) {
      const rows = await rpc("record_fam_legal_publication_observation", { p_date: body.date, p_ids: body.ids });
      const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
      if (!row || !Number.isSafeInteger(row.observed_count) || row.observed_count !== body.ids.length ||
          (row.new_count !== null && (!Number.isSafeInteger(row.new_count) || row.new_count < 0 || row.new_count > row.observed_count))) {
        return json({ ok: false, error_code: "invalid_legal_observation", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, observed_count: row.observed_count, new_count: row.new_count, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "reserve_owner_dispatch" && Object.keys(body).length === 1) {
      const reserved = await rpc("reserve_fam_owner_dispatch", {});
      if (typeof reserved !== "boolean") {
        return json({ ok: false, error_code: "invalid_owner_dispatch_reservation", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, reserved, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "owner_pr_observations" && Object.keys(body).length === 1) {
      const rows = await rpc("list_fam_owner_pr_observations", {});
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!Array.isArray(rows) || rows.length > 20 || rows.some(row =>
        !row || Object.keys(row).length !== 3 || !uuid.test(row.task_id) ||
        !Number.isSafeInteger(row.pr_number) || row.pr_number < 1 || row.pr_number > 99999999 ||
        typeof row.head_sha !== "string" || !/^[0-9a-f]{40}$/.test(row.head_sha))) {
        return json({ ok: false, error_code: "invalid_owner_pr_observations", stage: "rpc_validation", diagnostic_id: diagnosticId }, 502, diagnosticId);
      }
      return json({ ok: true, rows: rows.map(row => ({ task_id: row.task_id, pr_number: row.pr_number, head_sha: row.head_sha })), diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "record_owner_pr_observation" && Object.keys(body).length === 10 &&
      typeof body.task_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      Number.isSafeInteger(body.pr_number) && body.pr_number > 0 && body.pr_number <= 99999999 &&
      typeof body.head_sha === "string" && /^[0-9a-f]{40}$/.test(body.head_sha) &&
      ["owner_approved", "owner_rejected", "pr_closed", "revision_changed", "merged", "postmerge_verified"].includes(body.stage) &&
      (body.approval_kind === null || ["review", "owner_comment"].includes(body.approval_kind)) &&
      (body.merge_sha === null || (typeof body.merge_sha === "string" && /^[0-9a-f]{40}$/.test(body.merge_sha))) &&
      (body.run_id === null || (typeof body.run_id === "string" && /^[1-9][0-9]{0,19}$/.test(body.run_id))) &&
      (body.safety_run_id === null || (typeof body.safety_run_id === "string" && /^[1-9][0-9]{0,19}$/.test(body.safety_run_id))) &&
      (body.publication_run_id === null || (typeof body.publication_run_id === "string" && /^[1-9][0-9]{0,19}$/.test(body.publication_run_id)))) {
      const saved = await rpc("record_fam_owner_pr_observation", {
        p_task_id: body.task_id, p_pr_number: body.pr_number, p_head_sha: body.head_sha,
        p_stage: body.stage, p_approval_kind: body.approval_kind, p_merge_sha: body.merge_sha, p_run_id: body.run_id, p_safety_run_id: body.safety_run_id, p_publication_run_id: body.publication_run_id,
      });
      return json({ ok: true, saved: saved === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (body.action === "development_advisor_metrics" && Object.keys(body).length === 1) {
      const snapshots = await rpc("get_fam_development_advisor_snapshots", { p_days: 7 });
      const listingBands = new Set(["unknown", "suppressed", "5_9", "10_24", "25_plus"]);
      const ideaBands = new Set(["unknown", "none", "suppressed", "5_9", "10_24", "25_plus"]);
      if (!Array.isArray(snapshots) || snapshots.length > 7 || snapshots.some((row) =>
        !row || Object.keys(row).length !== 5 || typeof row.report_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.report_date) ||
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
          row.categories.some((item: Record<string, string>) => !item || Object.keys(item).length !== 3 ||
            !categories.has(item.category) || !severities.has(item.severity) || !buckets.has(item.count_bucket))) {
        return json({ ok: false, error: "invalid_moderation_summary" }, 502);
      }
      const seen = new Set(row.categories.map((item: Record<string, string>) => item.category + ":" + item.severity));
      if (seen.size !== row.categories.length ||
          (["none", "suppressed"].includes(row.total_bucket) && row.categories.length > 0)) {
        return json({ ok: false, error: "invalid_moderation_summary" }, 502);
      }
      return json({
        ok: true,
        summary: {
          generated_at: row.generated_at,
          total_bucket: row.total_bucket,
          categories: row.categories.map((item: Record<string, string>) => ({
            category: item.category,
            severity: item.severity,
            count_bucket: item.count_bucket,
          })),
        },
        diagnostic_id: diagnosticId,
      }, 200, diagnosticId);
    }

    // Read-only control tower link: no task IDs, descriptions or user information.
    if (body.action === "health" && Object.keys(body).length === 1) {
      const stats = await rpc("get_fam_current_staff_queue_health", {});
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
      const metrics = await rpc("get_fam_current_staff_task_metrics", {});
      const allowedAgents = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth", "legal", "integrator", "recruiter"]);
      const allowedStatuses = new Set(["queued", "claimed", "in_progress", "awaiting_approval", "blocked", "completed", "failed", "cancelled"]);
      if (!Array.isArray(metrics) || metrics.length > 70 || metrics.some((row) =>
        !row || !allowedAgents.has(row.agent_key) || !allowedStatuses.has(row.status) ||
        !Number.isSafeInteger(Number(row.count)) || Number(row.count) < 0 || Number(row.count) > 10_000_000
      )) return json({ ok: false, error: "invalid_task_metrics" }, 502);
      const safe = metrics.map((row) => ({ agent_key: row.agent_key, status: row.status, count: Number(row.count) }));
      return json({ ok: true, metrics: safe, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    const workerId = typeof body.worker_id === "string" && WORKER_ID_RE.test(body.worker_id)
      ? body.worker_id : null;
    if (["claim", "start", "heartbeat", "advance", "finish", "retry_qa"].includes(body.action) && !workerId) {
      return json({ ok: false, error_code: "invalid_worker", stage: "action_validation", diagnostic_id: diagnosticId }, 400, diagnosticId);
    }
    const qaReasons = new Set(["patch_validation", "proposed_tests", "regression_tests", "syntax"]);
    if (body.action === "retry_qa" && Object.keys(body).length === 4 &&
      typeof body.task_id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      qaReasons.has(body.reason)) {
      const scheduled = await rpc("schedule_fam_qwen_qa_retry", {
        p_task_id: body.task_id, p_worker_id: workerId, p_reason: body.reason,
      });
      return json({ ok: true, scheduled: scheduled === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }
    if (body.action === "claim" && Object.keys(body).length === 2) {
      const tasks = await rpc("claim_fam_agent_coder_tasks", {
        p_worker_id: workerId,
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
        !["audit_frontend_runtime", "audit_client_resilience", "audit_accessibility", "audit_agent_infrastructure", "owner_code_request"].includes(task.task_key) ||
        !EVENT_CODES.has(task.event_code) ||
        !PAGE_AREAS.has(task.page_area) ||
        !Number.isInteger(task.occurrences) ||
        task.occurrences < 0 ||
        task.occurrences > 1000 ||
        (task.task_key === "audit_agent_infrastructure" && (task.page_area !== "agent_infrastructure" || !INSPECTOR_SIGNALS.has(task.event_code) || task.occurrences < 1)) ||
        (task.task_key !== "audit_agent_infrastructure" && task.page_area === "agent_infrastructure") ||
        (task.event_code === "owner_request" && (task.occurrences !== 0 ||
          task.page_area !== (task.task_key === "audit_client_resilience" ? "listings" : "other") ||
          !["audit_frontend_runtime", "audit_client_resilience", "audit_accessibility", "owner_code_request"].includes(task.task_key))) ||
        (task.task_key === "owner_code_request" && (task.event_code !== "owner_request" ||
          !ownerTemplateForCanonical(task.task_instruction))) ||
        (task.task_key !== "owner_code_request" && task.task_instruction != null)
      ) {
        return json({ ok: false, error: "invalid_task_shape" }, 502);
      }
      const qaHint = await rpc("get_fam_qwen_qa_retry_hint", { p_task_id: task.id, p_worker_id: workerId });
      if (qaHint !== null && !qaReasons.has(qaHint)) {
        return json({ ok: false, error: "invalid_qa_hint" }, 502);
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
          ...(qaHint ? { qa_retry_hint: qaHint } : {}),
          ...(task.task_key === "owner_code_request" ? { owner_template: ownerTemplateForCanonical(task.task_instruction) } : {}),
        },
      });
    }

    if (
      body.action === "start" &&
      Object.keys(body).length === 3 &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id)
    ) {
      const started = await rpc("start_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: workerId,
        p_lease_seconds: 1800,
      });
      return json({ ok: true, started: started === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "heartbeat" &&
      Object.keys(body).length === 3 &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id)
    ) {
      const renewed = await rpc("heartbeat_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: workerId,
        p_lease_seconds: 1800,
      });
      return json({ ok: true, renewed: renewed === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "advance" &&
      (Object.keys(body).length === 4 || Object.keys(body).length === 7) &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      ["model_generated", "qa_passed", "pr_created", "qa_failed", "model_no_patch", "model_failed", "model_blocked"].includes(body.stage) &&
      ((body.stage === "pr_created" && Number.isSafeInteger(body.pr_number) && body.pr_number > 0 && body.pr_number < 100_000_000 &&
        typeof body.pr_url === "string" && body.pr_url === "https://github.com/spartakdubov059/fam-website/pull/" + body.pr_number &&
        typeof body.commit_sha === "string" && /^[0-9a-f]{40}$/.test(body.commit_sha)) ||
       (body.stage !== "pr_created" && body.pr_number === undefined && body.pr_url === undefined && body.commit_sha === undefined))
    ) {
      const advanced = await rpc("advance_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: workerId,
        p_stage: body.stage,
        p_pr_number: body.pr_number ?? null,
        p_pr_url: body.pr_url ?? null,
        p_commit_sha: body.commit_sha ?? null,
      });
      // A lost response after a successful write can be acknowledged on a
      // rerun of the same Actions run, without repeating the transition.
      const confirmed = advanced !== true && body.stage === "pr_created"
        ? await rpc("confirm_fam_qwen_pr_record", {
          p_task_id: body.task_id, p_worker_id: workerId, p_pr_number: body.pr_number,
          p_pr_url: body.pr_url, p_commit_sha: body.commit_sha,
        }) : false;
      return json({ ok: true, advanced: advanced === true || confirmed === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    if (
      body.action === "finish" &&
      Object.keys(body).length === 4 &&
      typeof body.task_id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id) &&
      ["model_no_patch", "model_failed", "model_blocked"].includes(body.result_code)
    ) {
      const saved = await rpc("finish_fam_agent_coder_task", {
        p_task_id: body.task_id,
        p_worker_id: workerId,
        p_result_code: body.result_code,
      });
      return json({ ok: true, saved: saved === true, diagnostic_id: diagnosticId }, 200, diagnosticId);
    }

    console.warn("fam_agent_coder_bridge_rejected", JSON.stringify({ diagnostic_id: diagnosticId, stage: "action_validation", error_code: "invalid_action", field_count: Object.keys(body).length }));
    return json({ ok: false, error_code: "invalid_action", stage: "action_validation", diagnostic_id: diagnosticId }, 400, diagnosticId);
  } catch (error) {
    const safeError = error as { code?: string; httpStatus?: number; rpc?: string };
    const errorCode = safeError?.code === "rpc_http_error" ? "rpc_http_error" : "bridge_execution_failed";
    const stage = safeError?.rpc === "finish_fam_agent_coder_task" ? "finish_rpc" : "rpc_or_action";
    console.error("fam_agent_coder_bridge_failed", JSON.stringify({ diagnostic_id: diagnosticId, stage, error_code: errorCode, http_status: Number.isInteger(safeError?.httpStatus) ? safeError.httpStatus : null, rpc: typeof safeError?.rpc === "string" ? safeError.rpc : null }));
    return json({ ok: false, error_code: errorCode, stage, diagnostic_id: diagnosticId }, 500, diagnosticId);
  }
});
