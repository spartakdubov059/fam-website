import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  validateQueueHealthResponse,
  fetchQueueHealth,
  inspectQueueHealth,
  validateAgentMetricsResponse,
  fetchAgentMetrics,
  validateDevelopmentAdvisorResponse,
  fetchDevelopmentAdvisorSnapshots,
  validateModerationSummaryResponse,
  fetchModerationSummary,
  validateLegalEvidenceSummaryResponse,
  fetchLegalEvidenceSummary,
  validateLegalEvidenceBaselineResponse,
  fetchLegalEvidenceBaseline,
  validateLegalEvidenceAppendResponse,
  appendLegalEvidenceObservation,
  fetchLegalDraftBaseline,
  appendLegalDraftObservation,
  fetchLegalDraftSummary,
  enqueueInspectorTask,
  mapInspectorWarning,
  validateInspectorEnqueueResponse,
} from "../../scripts/fam-governance-bridge.mjs";
import { buildModeratorRecommendations, inspectLegalEvidenceWarnings, makeReport, renderLegalObservationStatus, renderMinjustMonitorStatus, renderRegulationDraftStatus, renderModerationStatus, REPORT_MARKER } from "../../scripts/fam-agent-governance.mjs";

const values = Object.freeze({
  queued: 2,
  claimed: 0,
  in_progress: 0,
  failed_last_24h: 3,
  expired_leases: 1,
  oldest_queued_minutes: 200,
});

const edge = readFileSync(
  new URL("../../supabase/functions/fam-agent-coder-bridge/index.ts", import.meta.url),
  "utf8"
);
const workflow = readFileSync(
  new URL("../../.github/workflows/fam-agent-governance.yml", import.meta.url),
  "utf8"
);
const governanceScript = readFileSync(new URL("../../scripts/fam-agent-governance.mjs", import.meta.url), "utf8");
const inspectorMigration = readFileSync(new URL(
  "../../supabase/migrations/20261123194000_fam_inspector_bounded_coder_enqueue.sql",
  import.meta.url,
), "utf8");

test("accepts only six safe queue counters, not raw data or identifying fields", () => {
  const clean = validateQueueHealthResponse({ ok: true, queue: values });
  assert.deepEqual({ ...clean }, values);
  assert.equal(Object.isFrozen(clean), true);
  for (const extra of ["user_id", "email", "task_id", "payload", "description", "title"]) {
    assert.throws(() => validateQueueHealthResponse({
      ok: true, queue: { ...values, [extra]: "private" },
    }));
  }
  for (const count of [-1, "3", 1.5, NaN, Infinity, 10000001]) {
    assert.throws(() => validateQueueHealthResponse({
      ok: true, queue: { ...values, queued: count },
    }));
  }
  assert.throws(() => validateQueueHealthResponse({ ok: true, queue: null }));
});

test("governance polls read-only health with a fixed authenticated POST", async () => {
  let captured;
  const result = await fetchQueueHealth({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-governance-token",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return { ok: true, json: async () => ({ ok: true, queue: values }) };
    },
  });
  assert.equal(result.failed_last_24h, 3);
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers["x-fam-agent-token"], "test-governance-token");
  assert.deepEqual(JSON.parse(captured.options.body), { action: "health" });
  assert.equal("task_id" in JSON.parse(captured.options.body), false);
  assert.throws(() => validateQueueHealthResponse({ ok: false, queue: values }));
});

test("bridge failures are explicit and never reveal credentials", async () => {
  await assert.rejects(() => fetchQueueHealth({
    url: "http://localhost:8000", token: "test-governance-token",
    fetchImpl: async () => { throw Error("should not be called"); },
  }), /credentials unavailable/);
  await assert.rejects(() => fetchQueueHealth({
    url: "https://example.invalid", token: "test-governance-token",
    fetchImpl: async () => ({ ok: false, status: 401 }),
  }), /health request failed/);
});

test("agent metrics client sends a fixed authenticated read-only action", async () => {
  let request;
  const result = await fetchAgentMetrics({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-governance-token",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ ok: true, metrics: [{ agent_key: "technical", status: "completed", count: 2 }] }) };
    },
  });
  assert.deepEqual(result, [{ agent_key: "technical", status: "completed", count: 2 }]);
  assert.deepEqual(JSON.parse(request.options.body), { action: "metrics" });
  assert.throws(() => validateAgentMetricsResponse({ ok: true, metrics: [{ agent_key: "technical", status: "completed", count: 1, user_id: "x" }] }));
});

test("development advisor bridge exposes only bounded listing aggregates", async () => {
  let request;
  const snapshots = [{ report_date: "2026-11-27", generated_at: "2026-11-27T06:00:00Z", active_listings_band: "10_24", new_listings_24h_band: "suppressed", pending_council_ideas_band: "5_9" }];
  const result = await fetchDevelopmentAdvisorSnapshots({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-governance-token",
    fetchImpl: async (_url, options) => {
      request = options;
      return { ok: true, json: async () => ({ ok: true, snapshots }) };
    },
  });
  assert.deepEqual(result, snapshots);
  assert.deepEqual(JSON.parse(request.body), { action: "development_advisor_metrics" });
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], user_id: "private" }] }));
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], active_listings_band: "1_4" }] }));
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], active_listings_band: "none" }] }));
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], new_listings_24h_band: "none" }] }));
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], pending_council_ideas_band: "17" }] }));
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], pending_council_ideas: 17 }] }));
  assert.doesNotThrow(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...snapshots[0], pending_council_ideas_band: "unknown" }] }));
  assert.match(edge, /get_fam_development_advisor_snapshots/);
  assert.match(edge, /pending_council_ideas_band/);
  assert.match(edge, /const listingBands = new Set\(\["unknown", "suppressed", "5_9", "10_24", "25_plus"\]\)/);
  assert.match(edge, /const ideaBands = new Set\(\["unknown", "none", "suppressed", "5_9", "10_24", "25_plus"\]\)/);
  assert.match(edge, /active_listings_band/);
  assert.match(edge, /active_listings_band: row\.active_listings_band/);
  assert.match(edge, /pending_council_ideas_band: row\.pending_council_ideas_band/);
  assert.match(workflow, /fam-development-advisor\.test\.mjs/);
});

test("moderation bridge exposes only thresholded category buckets, never raw incident data", async () => {
  let request;
  const summary = {
    generated_at: "2026-11-27T06:00:00Z",
    total_bucket: "5_9",
    categories: [{ category: "targeted_harassment", severity: "medium", count_bucket: "5_9" }],
  };
  const result = await fetchModerationSummary({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-governance-token",
    fetchImpl: async (_url, options) => {
      request = options;
      return { ok: true, json: async () => ({ ok: true, summary }) };
    },
  });
  assert.deepEqual(result, summary);
  assert.deepEqual(JSON.parse(request.body), { action: "moderation_metrics" });
  assert.equal(request.headers["x-fam-agent-token"], "test-governance-token");
  for (const unsafe of [
    { ...summary, user_id: "private" },
    { ...summary, categories: [{ ...summary.categories[0], evidence_excerpt: "private" }] },
    { ...summary, categories: [{ category: "unknown", severity: "high", count_bucket: "5_9" }] },
    { ...summary, categories: [{ ...summary.categories[0], count_bucket: "1_4" }] },
    { ...summary, categories: [summary.categories[0], summary.categories[0]] },
    { ...summary, total_bucket: "suppressed" },
  ]) assert.throws(() => validateModerationSummaryResponse({ ok: true, summary: unsafe }));
  assert.match(edge, /get_fam_moderation_aggregate_summary/);
  assert.match(edge, /body\.action === "moderation_metrics"/);
  assert.match(workflow, /fam-governance-bridge\.test\.mjs/);
});

test("moderator report distinguishes no signal, suppressed data and unavailable source", () => {
  const none = renderModerationStatus({
    generated_at: "2026-11-27T06:00:00Z", total_bucket: "none", categories: [],
  }, "connected");
  assert.match(none, /школ с сигналами за последние 7 дней не обнаружено/);
  assert.match(none, /FAM_RU не оценён/);

  const suppressed = renderModerationStatus({
    generated_at: "2026-11-27T06:00:00Z", total_bucket: "suppressed", categories: [],
  }, "connected");
  assert.match(suppressed, /меньше пяти; данные скрыты/);

  const unavailable = renderModerationStatus(null, "unavailable");
  assert.match(unavailable, /результат неизвестен/);
  assert.doesNotMatch(makeReport(), /школ с сигналами за последние 7 дней не обнаружено/);
});

test("LEGAL summary accepts only two fixed scopes and metadata-only source observations", () => {
  const scopes = [
    { scope: "FAM_CURRENT", latest_checked_at: "2026-11-28T04:00:00Z", latest_status: "source_checked", observations_30d: 2 },
    { scope: "FAM_RU", latest_checked_at: null, latest_status: "not_assessed", observations_30d: 0 },
  ];
  assert.deepEqual(validateLegalEvidenceSummaryResponse({ ok: true, scopes }), scopes);
  for (const unsafe of [
    [scopes[0]],
    [scopes[0], scopes[0]],
    [scopes[0], { ...scopes[1], source_url: "https://publication.pravo.gov.ru/secret" }],
    [scopes[0], { ...scopes[1], latest_status: "approved" }],
    [scopes[0], { ...scopes[1], observations_30d: "0" }],
    [scopes[0], { ...scopes[1], observations_30d: 100_001 }],
    [scopes[0], { ...scopes[1], latest_checked_at: "2026-11-28T04:00:00Z" }],
    [scopes[0], { ...scopes[1], observations_30d: 1 }],
    [{ ...scopes[0], latest_checked_at: null }, scopes[1]],
    [{ ...scopes[0], observations_30d: 0 }, scopes[1]],
  ]) assert.throws(() => validateLegalEvidenceSummaryResponse({ ok: true, scopes: unsafe }));
});

test("LEGAL report distinguishes observations from readiness and keeps FAM scopes separate", () => {
  const report = renderLegalObservationStatus([
    { scope: "FAM_CURRENT", latest_checked_at: "2026-11-28T04:00:00Z", latest_status: "change_detected", observations_30d: 2 },
    { scope: "FAM_RU", latest_checked_at: null, latest_status: "not_assessed", observations_30d: 0 },
  ], "connected");
  assert.match(report, /FAM_CURRENT.*изменение источника, требуется проверка человеком/);
  assert.match(report, /FAM_RU.*наблюдений в архиве нет/);
  assert.match(report, /не устанавливает применимость закона, юридическую готовность или разрешение на выпуск/);
  assert.match(renderLegalObservationStatus(null, "unavailable"), /статус неизвестен/);
});

test("LEGAL summary bridge sends one fixed read-only action and rejects extra fields", async () => {
  const scopes = [
    { scope: "FAM_CURRENT", latest_checked_at: null, latest_status: "not_assessed", observations_30d: 0 },
    { scope: "FAM_RU", latest_checked_at: null, latest_status: "not_assessed", observations_30d: 0 },
  ];
  let request;
  const result = await fetchLegalEvidenceSummary({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-governance-token",
    fetchImpl: async (_url, options) => {
      request = options;
      return { ok: true, json: async () => ({ ok: true, scopes }) };
    },
  });
  assert.deepEqual(result, scopes);
  assert.deepEqual(JSON.parse(request.body), { action: "legal_evidence_summary" });
  assert.match(edge, /get_fam_legal_evidence_summary/);
  assert.match(edge, /LEGAL_ARCHIVE_ACTIONS/);
  assert.match(edge, /body\.action === "legal_evidence_summary"/);
  assert.throws(() => validateLegalEvidenceSummaryResponse({ ok: true, scopes: scopes.map((row) => ({ ...row, user_id: "private" })) }));
});

test("LEGAL MinJust baseline and append use fixed scopes, URLs, source and integrator actions", async () => {
  const digest = "a".repeat(64);
  const baseline = {
    source_url: "https://minjust.gov.ru/ru/documents/",
    document_id: "snapshot-" + digest,
    document_sha256: digest,
    checked_at: "2026-12-01T04:00:00Z",
  };
  let request;
  const fetched = await fetchLegalEvidenceBaseline({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-integrator-token",
    scope: "FAM_CURRENT",
    fetchImpl: async (_url, options) => {
      request = options;
      return { ok: true, json: async () => ({ ok: true, baseline, diagnostic_id: "11111111-1111-4111-8111-111111111111" }) };
    },
  });
  assert.deepEqual(fetched, baseline);
  assert.deepEqual(JSON.parse(request.body), { action: "legal_evidence_baseline", scope: "FAM_CURRENT" });
  assert.throws(() => validateLegalEvidenceBaselineResponse({ ok: true, baseline: { ...baseline, title: "private" }, diagnostic_id: "11111111-1111-4111-8111-111111111111" }));
  assert.throws(() => validateLegalEvidenceBaselineResponse({ ok: true, baseline: { ...baseline, source_url: "http://minjust.gov.ru/ru/documents/" }, diagnostic_id: "11111111-1111-4111-8111-111111111111" }));
  await assert.rejects(() => fetchLegalEvidenceBaseline({
    url: "https://example.invalid", token: "test-integrator-token", scope: "SHARED",
  }));

  const observation = {
    scope: "FAM_CURRENT", revision: "b".repeat(40), criterion_id: "official_source_review",
    source_id: "minjust_document_catalog", source_url: "https://minjust.gov.ru/ru/documents/",
    status: "change_detected", document_id: "snapshot-" + digest, document_sha256: digest,
  };
  const appended = await appendLegalEvidenceObservation({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-integrator-token", observation,
    fetchImpl: async (_url, options) => {
      request = options;
      return { ok: true, json: async () => ({ ok: true, inserted: true, status: "change_detected", decision: "pending_human_review", diagnostic_id: "11111111-1111-4111-8111-111111111111" }) };
    },
  });
  assert.deepEqual(appended, { inserted: true, status: "change_detected", decision: "pending_human_review" });
  assert.deepEqual(JSON.parse(request.body), { action: "legal_evidence_append", ...observation });
  assert.equal(request.headers["x-fam-agent-token"], "test-integrator-token");
  assert.throws(() => validateLegalEvidenceAppendResponse({ ok: true, inserted: true, status: "merged", decision: "confirmed", diagnostic_id: "11111111-1111-4111-8111-111111111111" }, "change_detected"));
  await assert.rejects(() => appendLegalEvidenceObservation({
    url: "https://example.invalid", token: "test-integrator-token",
    observation: { ...observation, source_url: "https://evil.example/" },
  }));
});

test("draft-law archive bridge accepts only fixed hashed metadata and reports pending human review", async () => {
  const hash = "c".repeat(64);
  const baseline = { document_id: "snapshot-" + hash, document_sha256: hash, checked_at: "2026-12-01T04:00:00Z" };
  let request;
  const fetched = await fetchLegalDraftBaseline({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge", token: "test-integrator-token", scope: "FAM_CURRENT",
    fetchImpl: async (_url, options) => { request = options; return { ok: true, json: async () => ({ ok: true, baseline, diagnostic_id: "11111111-1111-4111-8111-111111111111" }) }; },
  });
  assert.deepEqual(fetched, baseline);
  assert.deepEqual(JSON.parse(request.body), { action: "legal_draft_baseline", scope: "FAM_CURRENT" });
  const observation = {
    scope: "FAM_CURRENT", revision: "d".repeat(40), criterion_id: "official_source_review",
    source_id: "regulation_draft_catalog",
    source_url: "https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department",
    status: "change_detected", document_id: "snapshot-" + hash, document_sha256: hash,
  };
  const appended = await appendLegalDraftObservation({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge", token: "test-integrator-token", observation,
    fetchImpl: async (_url, options) => { request = options; return { ok: true, json: async () => ({ ok: true, inserted: true, status: "change_detected", decision: "pending_human_review", diagnostic_id: "11111111-1111-4111-8111-111111111111" }) }; },
  });
  assert.equal(appended.inserted, true);
  assert.deepEqual(JSON.parse(request.body), { action: "legal_draft_append", ...observation });
  await assert.rejects(() => appendLegalDraftObservation({
    url: "https://example.invalid", token: "test-integrator-token", observation: { ...observation, source_id: "minjust_document_catalog" },
  }));
  const rows = ["FAM_CURRENT", "FAM_RU"].map((scope) => ({ scope, latest_checked_at: null, latest_status: "not_assessed", pending_changes: 0 }));
  const summary = await fetchLegalDraftSummary({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge", token: "test-integrator-token",
    fetchImpl: async (_url, options) => { request = options; return { ok: true, json: async () => ({ ok: true, scopes: rows }) }; },
  });
  assert.deepEqual(summary, rows);
  assert.deepEqual(JSON.parse(request.body), { action: "legal_draft_summary" });
  const report = makeReport({ legalDraftMonitor: { status: "source_checked", item_count: 100, new_changes: 1 }, legalDraftSummary: rows });
  assert.match(report, /только последние 100 проектов/);
  assert.match(renderRegulationDraftStatus({ status: "source_checked", item_count: 100, new_changes: 0 }, rows), /не юридическое заключение/);
  assert.match(edge, /append_fam_legal_draft_observation/);
  assert.match(edge, /get_fam_legal_draft_summary/);
});

test("LEGAL report keeps catalog changes advisory and human-reviewed", () => {
  const changed = [
    { scope: "FAM_CURRENT", latest_checked_at: "2026-12-01T04:00:00Z", latest_status: "change_detected", observations_30d: 2 },
    { scope: "FAM_RU", latest_checked_at: "2026-12-01T04:00:00Z", latest_status: "source_checked", observations_30d: 1 },
  ];
  const warning = inspectLegalEvidenceWarnings(changed);
  assert.equal(warning.length, 1);
  assert.match(warning[0].message, /проверка человеком/);
  const report = makeReport({ legalEvidenceSummary: changed, legalEvidenceLink: "connected",
    legalSourceMonitor: { status: "source_checked", new_changes: 1 } });
  assert.match(report, /Обнаружено изменений каталога: 1/);
  assert.match(report, /ограниченный источник документов Минюста, не полный монитор законодательства/);
  assert.match(renderMinjustMonitorStatus({ status: "baseline_unavailable" }), /изменение не оценено/);
});

test("moderator recommendations are fixed QA-only guidance from thresholded categories", () => {
  const summary = {
    generated_at: "2026-11-27T06:00:00Z",
    total_bucket: "5_9",
    categories: [
      { category: "targeted_harassment", severity: "medium", count_bucket: "5_9" },
      { category: "threat_or_intimidation", severity: "high", count_bucket: "10_24" },
      { category: "unknown", severity: "high", count_bucket: "25_plus" },
      { category: "unsafe_image", severity: "critical", count_bucket: "5_9" },
    ],
  };
  const recommendations = buildModeratorRecommendations(summary);
  assert.equal(recommendations.length, 2);
  assert.ok(recommendations.every((item) => item.includes("синтетическ")));
  assert.ok(recommendations.every((item) => !/ученик|наказать|санкц|заблокировать/i.test(item)));

  for (const total_bucket of ["none", "suppressed"]) {
    assert.deepEqual(buildModeratorRecommendations({ ...summary, total_bucket }), []);
  }
  const report = renderModerationStatus(summary, "connected");
  assert.match(report, /Рекомендации для Испытателя \(QA\)/);
  assert.match(report, /без санкций, автоматических задач и изменений production/);
  assert.match(renderModerationStatus({ ...summary, total_bucket: "suppressed", categories: [] }, "connected"), /Рекомендаций по агрегату нет/);
});

test("INSPECTOR maps only high-confidence technical warnings to a fixed task allowlist", () => {
  assert.deepEqual(mapInspectorWarning({ code: "postmerge_workflow_failure", severity: "high", count: 2 }), {
    signal_code: "ci_workflow_failure", source: "github_actions",
    confirmed: true, source_verified: true, occurrences: 2,
  });
  assert.equal(mapInspectorWarning({ code: "supabase_expired_leases", severity: "high", count: 1 }).source, "worker_queue");
  assert.deepEqual(mapInspectorWarning({ code: "supabase_expired_leases", severity: "high", count: 0 }).occurrences, 1);
  for (const warning of [
    { code: "stale_prs", severity: "medium", count: 5 },
    { code: "postmerge_deployment", severity: "high", count: 1 },
    { code: "arbitrary", severity: "high", count: 1 },
  ]) assert.equal(mapInspectorWarning(warning), null);
});

test("INSPECTOR enqueue sends only a fixed code, synthetic event key, and bounded count", async () => {
  let request;
  const result = await enqueueInspectorTask({
    url: "https://example.invalid/functions/v1/fam-agent-coder-bridge",
    token: "test-governance-token", signalCode: "synthetic_ci_workflow_failure",
    eventId: "synthetic:12345", occurrences: 1,
    fetchImpl: async (_url, options) => {
      request = options;
      return { ok: true, json: async () => ({ ok: true, task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" }) };
    },
  });
  assert.deepEqual(result, { task_created: true, task_id: "11111111-1111-4111-8111-111111111111", reason: "queued" });
  assert.deepEqual(JSON.parse(request.body), {
    action: "inspector_enqueue", signal_code: "synthetic_ci_workflow_failure", event_id: "synthetic:12345", occurrences: 1,
  });
  assert.equal(request.headers["x-fam-agent-token"], "test-governance-token");
  for (const body of [
    { ok: true, task_created: true, task_id: "not-uuid", reason: "queued" },
    { ok: true, task_created: false, reason: "contains student data" },
  ]) assert.throws(() => validateInspectorEnqueueResponse(body));
  await assert.rejects(() => enqueueInspectorTask({
    url: "https://example.invalid", token: "test-governance-token", signalCode: "freeform",
    eventId: "raw-log-text", occurrences: 1,
  }));
});

test("server queue uses dedup, seven-day cooldown, two attempts and no raw logs", () => {
  assert.match(inspectorMigration, /event_id text primary key/);
  assert.match(inspectorMigration, /interval '7 days'/);
  assert.ok(inspectorMigration.includes("'audit_agent_infrastructure'"));
  assert.match(inspectorMigration, /max_attempts/);
  assert.match(inspectorMigration, /'scheduled_audit',false[\s\S]*?\),\s*2\s*\)/);
  assert.match(inspectorMigration, /p_signal_code not in \([\s\S]*?'qwen_stuck_run'/);
  assert.doesNotMatch(inspectorMigration, /p_description|p_payload|raw_log|student_message/i);
  assert.match(workflow, /synthetic_signal/);
  assert.match(workflow, /actions: write/);
  assert.match(governanceScript, /GITHUB_EVENT_NAME === "workflow_dispatch"/);
  assert.match(governanceScript, /runInspectorPipeline\(/);
  assert.match(governanceScript, /enqueue: \(signal\) => enqueueInspectorTask/);
  assert.match(governanceScript, /dispatch: \(\) => api\("\/actions\/workflows\/fam-codex-developer\.yml\/dispatches"/);
  assert.doesNotMatch(governanceScript, /gh pr merge/);
});

test("INSPECTOR differentiates healthy, failed and stalled aggregate queue", () => {
  assert.deepEqual(inspectQueueHealth({ ...values, failed_last_24h: 0, expired_leases: 0, queued: 0 }), []);
  const warningCodes = inspectQueueHealth(values).map((x) => x.code);
  assert.deepEqual(warningCodes, [
    "supabase_queue_failures", "supabase_expired_leases", "supabase_oldest_queued",
  ]);
  assert.deepEqual(inspectQueueHealth(null), []);
});

test("report marks disconnected bridge as unknown, never as healthy", () => {
  const notConfigured = makeReport({ count: 0 });
  assert.match(notConfigured, /Связь Supabase → GitHub не настроена/);
  assert.ok(notConfigured.includes(REPORT_MARKER));
  const failed = makeReport({ queueLink: "unavailable" });
  assert.match(failed, /здоровье очереди не подтверждено/);
  const connected = makeReport({ queueHealth: values, queueLink: "connected" });
  assert.match(connected, /с ошибками за сутки 3/);
  assert.doesNotMatch(connected, /test-governance-token|user_id|payload/);
});

test("edge function requires server token and exposes only fixed aggregate RPC on health", () => {
  assert.match(edge, /const integratorAction = body\.action === "resolve" \|\| LEGAL_ARCHIVE_ACTIONS\.has\(body\.action\)/);
  assert.match(edge, /if \(!expectedToken \|\|[\s\S]*?await sameSecret/);
  assert.match(edge, /origin_not_allowed/);
  assert.match(edge, /body\.action === "health" && Object\.keys\(body\)\.length === 1/);
  assert.match(edge, /rpc\("get_fam_agent_queue_health", \{\}\)/);
  assert.match(edge, /return json\(\{ ok: true, queue: safe, diagnostic_id: diagnosticId \}, 200, diagnosticId\)/);
  assert.doesNotMatch(edge, /rpc\(body\./);
  assert.match(workflow, /FAM_AGENT_BRIDGE_URL: \$\{\{ secrets\.FAM_AGENT_BRIDGE_URL \}\}/);
  assert.match(workflow, /FAM_AGENT_WORKER_TOKEN: \$\{\{ secrets\.FAM_AGENT_WORKER_TOKEN \}\}/);
  assert.match(workflow, /FAM_AGENT_INTEGRATOR_TOKEN: \$\{\{ secrets\.FAM_AGENT_INTEGRATOR_TOKEN \}\}/);
  assert.match(workflow, /github\.event_name != 'pull_request'/);
  assert.match(workflow, /contents: read/);
  assert.match(edge, /body\.action === "inspector_enqueue"/);
  assert.match(edge, /rpc\("enqueue_fam_agent_inspector_task"/);
  assert.doesNotMatch(edge, /INSPECTOR_SIGNALS\.has\(body\.signal_code\)[\s\S]*?body\.description/);
  assert.doesNotMatch(workflow, /gh pr merge/);
});
