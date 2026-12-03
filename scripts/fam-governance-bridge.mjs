// Read-only bridge client for the FAM GitHub governance control tower.
// The server returns fixed aggregate counts only, never task payloads or user data.
const FIELDS = Object.freeze([
  "queued", "claimed", "in_progress", "failed_last_24h",
  "expired_leases", "oldest_queued_minutes",
]);

export const INSPECTOR_SIGNAL_CODES = Object.freeze([
  "ci_workflow_failure", "worker_queue_failure", "worker_expired_lease",
  "qwen_repeated_failure", "qwen_stuck_run", "synthetic_ci_workflow_failure",
]);

export function mapInspectorWarning(warning) {
  const mapping = {
    postmerge_workflow_failure: { signal_code: "ci_workflow_failure", source: "github_actions" },
    supabase_queue_failures: { signal_code: "worker_queue_failure", source: "worker_queue" },
    supabase_expired_leases: { signal_code: "worker_expired_lease", source: "worker_queue" },
    repeated_failures: { signal_code: "qwen_repeated_failure", source: "github_actions" },
    stuck_runs: { signal_code: "qwen_stuck_run", source: "github_actions" },
  };
  if (!warning || warning.severity !== "high" || !Object.hasOwn(mapping, warning.code)) return null;
  return Object.freeze({
    ...mapping[warning.code],
    confirmed: true,
    source_verified: true,
    occurrences: Number.isSafeInteger(warning.count) ? Math.max(1, Math.min(warning.count, 1000)) : 1,
  });
}

export function validateInspectorEnqueueResponse(body) {
  if (!body || typeof body !== "object" || body.ok !== true || typeof body.task_created !== "boolean" ||
      typeof body.reason !== "string" || !/^[a-z_]{1,48}$/.test(body.reason) ||
      (body.task_created && (typeof body.task_id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.task_id)))) {
    throw new Error("Invalid INSPECTOR enqueue response");
  }
  return Object.freeze({
    task_created: body.task_created,
    ...(body.task_created ? { task_id: body.task_id } : {}),
    reason: body.reason,
  });
}

export async function enqueueInspectorTask({ url, token, signalCode, eventId, occurrences, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      !INSPECTOR_SIGNAL_CODES.includes(signalCode) || typeof eventId !== "string" ||
      !/^[a-z0-9:_-]{3,100}$/.test(eventId) || !Number.isSafeInteger(occurrences) || occurrences < 1 || occurrences > 1000) {
    throw new Error("Invalid allowlisted INSPECTOR task signal");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "inspector_enqueue", signal_code: signalCode, event_id: eventId, occurrences }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("INSPECTOR enqueue bridge request failed");
  return validateInspectorEnqueueResponse(await response.json());
}

export function validateQueueHealthResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      body.ok !== true || !body.queue || typeof body.queue !== "object" ||
      Array.isArray(body.queue)) {
    throw new Error("Invalid FAM aggregate queue health response");
  }
  const keys = Object.keys(body.queue);
  if (keys.length !== FIELDS.length || keys.some((key) => !FIELDS.includes(key))) {
    throw new Error("Unexpected fields in FAM aggregate queue health response");
  }
  const result = Object.create(null);
  for (const field of FIELDS) {
    const value = body.queue[field];
    if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
      throw new Error("Invalid FAM aggregate queue counter");
    }
    result[field] = value;
  }
  return Object.freeze(result);
}

export async function fetchQueueHealth({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) ||
      typeof token !== "string" || token.length < 12) {
    throw new Error("FAM governance bridge credentials unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-fam-agent-token": token,
    },
    body: JSON.stringify({ action: "health" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response || response.ok !== true) {
    throw new Error("FAM governance bridge health request failed");
  }
  return validateQueueHealthResponse(await response.json());
}

export function inspectQueueHealth(queue) {
  if (!queue) return [];
  const warnings = [];
  if (queue.failed_last_24h >= 3) {
    warnings.push({
      code: "supabase_queue_failures", severity: "high",
      count: queue.failed_last_24h,
      message: "Фоновая очередь Supabase: не менее трёх неудачных задач за 24 часа",
    });
  }
  if (queue.expired_leases > 0) {
    warnings.push({
      code: "supabase_expired_leases", severity: "high",
      count: queue.expired_leases,
      message: "В фоновой очереди Supabase есть задания с истёкшей арендой",
    });
  }
  if (queue.queued > 0 && queue.oldest_queued_minutes >= 180) {
    warnings.push({
      code: "supabase_oldest_queued", severity: "medium",
      count: queue.queued,
      message: "Ожидающее задание в Supabase находится в очереди более трёх часов",
    });
  }
  return warnings;
}

const METRIC_AGENTS = new Set(["orchestrator", "technical", "database", "moderation", "safety", "quality", "growth"]);
const METRIC_STATES = new Set(["queued", "claimed", "in_progress", "blocked", "completed", "failed", "cancelled"]);

export function validateAgentMetricsResponse(body) {
  if (!body || typeof body !== "object" || body.ok !== true || !Array.isArray(body.metrics) || body.metrics.length > 49) {
    throw new Error("Invalid aggregate agent metrics response");
  }
  return Object.freeze(body.metrics.map((row) => {
    if (!row || Object.keys(row).length !== 3 || !METRIC_AGENTS.has(row.agent_key) || !METRIC_STATES.has(row.status) ||
        !Number.isSafeInteger(row.count) || row.count < 0 || row.count > 10_000_000) {
      throw new Error("Invalid aggregate agent metrics row");
    }
    return Object.freeze({ agent_key: row.agent_key, status: row.status, count: row.count });
  }));
}

export async function fetchAgentMetrics({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("FAM governance bridge credentials unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "metrics" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM aggregate metrics request failed");
  return validateAgentMetricsResponse(await response.json());
}

export function validateDevelopmentAdvisorResponse(body) {
  if (!body || typeof body !== "object" || body.ok !== true || !Array.isArray(body.snapshots) || body.snapshots.length > 14) {
    throw new Error("Invalid development advisor aggregate response");
  }
  return Object.freeze(body.snapshots.map((row) => {
    if (!row || Object.keys(row).length !== 5 ||
        typeof row.report_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.report_date) ||
        typeof row.generated_at !== "string" || !Number.isFinite(Date.parse(row.generated_at)) ||
        !["unknown", "suppressed", "5_9", "10_24", "25_plus"].includes(row.active_listings_band) ||
        !["unknown", "suppressed", "5_9", "10_24", "25_plus"].includes(row.new_listings_24h_band) ||
        !["unknown", "none", "suppressed", "5_9", "10_24", "25_plus"].includes(row.pending_council_ideas_band)) {
      throw new Error("Invalid development advisor aggregate row");
    }
    return Object.freeze({
      report_date: row.report_date,
      generated_at: row.generated_at,
      active_listings_band: row.active_listings_band,
      new_listings_24h_band: row.new_listings_24h_band,
      pending_council_ideas_band: row.pending_council_ideas_band,
    });
  }));
}

export async function fetchDevelopmentAdvisorSnapshots({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("FAM governance bridge credentials unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "development_advisor_metrics" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM development advisor aggregate request failed");
  return validateDevelopmentAdvisorResponse(await response.json());
}

const MODERATION_CATEGORIES = new Set([
  "targeted_harassment", "hate_or_discrimination", "threat_or_intimidation",
  "negative_personal_call", "spam_or_repeated_abuse", "unsafe_image",
  "personal_data_in_image", "unclear_safety_signal",
]);
const MODERATION_SEVERITIES = new Set(["medium", "high"]);
const MODERATION_BUCKETS = new Set(["5_9", "10_24", "25_plus"]);
const MODERATION_TOTAL_BUCKETS = new Set(["none", "suppressed", ...MODERATION_BUCKETS]);

export function validateModerationSummaryResponse(body) {
  const row = body?.summary;
  if (!body || typeof body !== "object" || body.ok !== true || !row || typeof row !== "object" ||
      Array.isArray(row) || Object.keys(row).length !== 3 ||
      typeof row.generated_at !== "string" || !Number.isFinite(Date.parse(row.generated_at)) ||
      !MODERATION_TOTAL_BUCKETS.has(row.total_bucket) || !Array.isArray(row.categories) || row.categories.length > 16) {
    throw new Error("Invalid protected moderation aggregate response");
  }
  const seen = new Set();
  const categories = row.categories.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 3 ||
        !MODERATION_CATEGORIES.has(item.category) || !MODERATION_SEVERITIES.has(item.severity) ||
        !MODERATION_BUCKETS.has(item.count_bucket)) {
      throw new Error("Invalid moderation aggregate category");
    }
    const key = item.category + ":" + item.severity;
    if (seen.has(key)) throw new Error("Duplicate moderation aggregate category");
    seen.add(key);
    return Object.freeze({ category: item.category, severity: item.severity, count_bucket: item.count_bucket });
  });
  if ((row.total_bucket === "none" || row.total_bucket === "suppressed") && categories.length) {
    throw new Error("Suppressed moderation summary contains category details");
  }
  return Object.freeze({
    generated_at: row.generated_at,
    total_bucket: row.total_bucket,
    categories: Object.freeze(categories),
  });
}

export async function fetchModerationSummary({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("FAM governance bridge credentials unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "moderation_metrics" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM moderation aggregate request failed");
  return validateModerationSummaryResponse(await response.json());
}

const LEGAL_SCOPES = Object.freeze(["FAM_CURRENT", "FAM_RU"]);
const LEGAL_OBSERVATION_STATUSES = new Set([
  "not_assessed", "source_checked", "change_detected", "source_unavailable",
]);

export function validateLegalEvidenceSummaryResponse(body) {
  if (!body || typeof body !== "object" || body.ok !== true ||
      !Array.isArray(body.scopes) || body.scopes.length !== LEGAL_SCOPES.length) {
    throw new Error("Invalid legal evidence summary response");
  }
  const seen = new Set();
  const rows = body.scopes.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== 4 ||
        !LEGAL_SCOPES.includes(row.scope) || seen.has(row.scope) ||
        !LEGAL_OBSERVATION_STATUSES.has(row.latest_status) ||
        (row.latest_checked_at !== null &&
          (typeof row.latest_checked_at !== "string" || !Number.isFinite(Date.parse(row.latest_checked_at)))) ||
        !Number.isSafeInteger(row.observations_30d) || row.observations_30d < 0 || row.observations_30d > 100_000 ||
        (row.latest_status === "not_assessed" && (row.latest_checked_at !== null || row.observations_30d !== 0)) ||
        (row.latest_status !== "not_assessed" && (row.latest_checked_at === null || row.observations_30d < 1))) {
      throw new Error("Invalid legal evidence scope row");
    }
    seen.add(row.scope);
    return Object.freeze({
      scope: row.scope,
      latest_checked_at: row.latest_checked_at,
      latest_status: row.latest_status,
      observations_30d: row.observations_30d,
    });
  });
  if (LEGAL_SCOPES.some((scope) => !seen.has(scope))) throw new Error("Legal evidence scope is missing");
  return Object.freeze(LEGAL_SCOPES.map((scope) => rows.find((row) => row.scope === scope)));
}

export async function fetchLegalEvidenceSummary({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("FAM governance bridge credentials unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_evidence_summary" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM legal evidence summary request failed");
  return validateLegalEvidenceSummaryResponse(await response.json());
}

const MINJUST_CATALOG_URL = "https://minjust.gov.ru/ru/documents/";
const MINJUST_CATALOG_SOURCE_ID = "minjust_document_catalog";

export function validateLegalEvidenceBaselineResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.ok !== true ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.diagnostic_id || "") ||
      ![null, undefined].includes(body.baseline) &&
        (!body.baseline || typeof body.baseline !== "object" || Array.isArray(body.baseline) ||
          Object.keys(body.baseline).length !== 4 || body.baseline.source_url !== MINJUST_CATALOG_URL ||
          typeof body.baseline.document_id !== "string" ||
          !/^snapshot-[0-9a-f]{64}$/.test(body.baseline.document_id) ||
          typeof body.baseline.document_sha256 !== "string" ||
          !/^[0-9a-f]{64}$/.test(body.baseline.document_sha256) ||
          body.baseline.document_id !== "snapshot-" + body.baseline.document_sha256 ||
          typeof body.baseline.checked_at !== "string" || !Number.isFinite(Date.parse(body.baseline.checked_at)))) {
    throw new Error("Invalid legal source baseline response");
  }
  return body.baseline ? Object.freeze({ ...body.baseline }) : null;
}

export async function fetchLegalEvidenceBaseline({ url, token, scope, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      !LEGAL_SCOPES.includes(scope)) throw new Error("FAM governance bridge credentials unavailable");
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_evidence_baseline", scope }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM legal evidence baseline request failed");
  return validateLegalEvidenceBaselineResponse(await response.json());
}

export function validateLegalEvidenceAppendResponse(body, expectedStatus) {
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 5 ||
      body.ok !== true || typeof body.inserted !== "boolean" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.diagnostic_id || "") ||
      !["source_checked", "change_detected", "source_unavailable"].includes(body.status) ||
      body.status !== expectedStatus || body.decision !== "pending_human_review") {
    throw new Error("Invalid legal evidence append response");
  }
  return Object.freeze({ inserted: body.inserted, status: body.status, decision: body.decision });
}

export async function appendLegalEvidenceObservation({ url, token, observation, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      !observation || typeof observation !== "object" || Array.isArray(observation) ||
      Object.keys(observation).length !== 8 || !LEGAL_SCOPES.includes(observation.scope) ||
      !/^[0-9a-f]{40}$/i.test(observation.revision || "") ||
      observation.criterion_id !== "official_source_review" ||
      observation.source_id !== MINJUST_CATALOG_SOURCE_ID || observation.source_url !== MINJUST_CATALOG_URL ||
      !["source_checked", "change_detected", "source_unavailable"].includes(observation.status) ||
      typeof observation.document_id !== "string" || typeof observation.document_sha256 !== "string" ||
      (observation.status === "source_unavailable" && (observation.document_id !== "" || observation.document_sha256 !== "")) ||
      (observation.status !== "source_unavailable" &&
        (!/^snapshot-[0-9a-f]{64}$/.test(observation.document_id) ||
          observation.document_id !== "snapshot-" + observation.document_sha256 ||
          !/^[0-9a-f]{64}$/.test(observation.document_sha256)))) {
    throw new Error("Invalid legal evidence observation");
  }
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_evidence_append", ...observation }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM legal evidence append request failed");
  return validateLegalEvidenceAppendResponse(await response.json(), observation.status);
}

const REGULATION_DRAFT_URL = "https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department";
const REGULATION_DRAFT_ID = "regulation_draft_catalog";

export function validateLegalDraftBaselineResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.ok !== true ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.diagnostic_id || "") ||
      (body.baseline != null && (!body.baseline || Object.keys(body.baseline).length !== 3 ||
        typeof body.baseline.document_id !== "string" || !/^snapshot-[0-9a-f]{64}$/.test(body.baseline.document_id) ||
        typeof body.baseline.document_sha256 !== "string" || body.baseline.document_id !== "snapshot-" + body.baseline.document_sha256 ||
        typeof body.baseline.checked_at !== "string" || !Number.isFinite(Date.parse(body.baseline.checked_at))))) {
    throw new Error("Invalid legal draft baseline response");
  }
  return body.baseline ? Object.freeze({ ...body.baseline }) : null;
}

export async function fetchLegalDraftBaseline({ url, token, scope, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      !["FAM_CURRENT", "FAM_RU"].includes(scope)) throw new Error("FAM governance bridge credentials unavailable");
  const response = await fetchImpl(url, {
    method: "POST", headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_draft_baseline", scope }), signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM legal draft baseline request failed");
  return validateLegalDraftBaselineResponse(await response.json());
}

export async function appendLegalDraftObservation({ url, token, observation, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12 ||
      !observation || typeof observation !== "object" || Array.isArray(observation) || Object.keys(observation).length !== 8 ||
      !["FAM_CURRENT", "FAM_RU"].includes(observation.scope) || !/^[0-9a-f]{40}$/i.test(observation.revision || "") ||
      observation.criterion_id !== "official_source_review" || observation.source_id !== REGULATION_DRAFT_ID ||
      observation.source_url !== REGULATION_DRAFT_URL ||
      !["source_checked", "change_detected", "source_unavailable"].includes(observation.status) ||
      typeof observation.document_id !== "string" || typeof observation.document_sha256 !== "string" ||
      (observation.status === "source_unavailable" && (observation.document_id !== "" || observation.document_sha256 !== "")) ||
      (observation.status !== "source_unavailable" && (!/^snapshot-[0-9a-f]{64}$/.test(observation.document_id) ||
        observation.document_id !== "snapshot-" + observation.document_sha256 || !/^[0-9a-f]{64}$/.test(observation.document_sha256)))) {
    throw new Error("Invalid legal draft evidence observation");
  }
  const response = await fetchImpl(url, {
    method: "POST", headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_draft_append", ...observation }), signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM legal draft append request failed");
  return validateLegalEvidenceAppendResponse(await response.json(), observation.status);
}

export function validateLegalDraftSummaryResponse(body) {
  if (!body || body.ok !== true || !Array.isArray(body.scopes) || body.scopes.length !== 2 ||
      new Set(body.scopes.map((row) => row?.scope)).size !== 2 || body.scopes.some((row) =>
        !row || Object.keys(row).length !== 4 || !["FAM_CURRENT", "FAM_RU"].includes(row.scope) ||
        (row.latest_checked_at !== null && (typeof row.latest_checked_at !== "string" || !Number.isFinite(Date.parse(row.latest_checked_at)))) ||
        !["not_assessed", "source_checked", "change_detected", "source_unavailable"].includes(row.latest_status) ||
        !Number.isSafeInteger(row.pending_changes) || row.pending_changes < 0 || row.pending_changes > 100_000)) {
    throw new Error("Invalid legal draft summary response");
  }
  return Object.freeze(body.scopes.map((row) => Object.freeze({ ...row })));
}

export async function fetchLegalDraftSummary({ url, token, fetchImpl = fetch }) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || typeof token !== "string" || token.length < 12) {
    throw new Error("FAM governance bridge credentials unavailable");
  }
  const response = await fetchImpl(url, {
    method: "POST", headers: { "Content-Type": "application/json", "x-fam-agent-token": token },
    body: JSON.stringify({ action: "legal_draft_summary" }), signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) throw new Error("FAM legal draft summary request failed");
  return validateLegalDraftSummaryResponse(await response.json());
}
