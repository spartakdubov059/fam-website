import { createHash } from "node:crypto";

const SHA = /^[0-9a-f]{40}$/i;
const ENTRY_SHA = /^[0-9a-f]{64}$/;
const SCOPES = new Set(["FAM_CURRENT", "FAM_RU"]);
const OFFICIAL_HOSTS = new Set(["pravo.gov.ru", "publication.pravo.gov.ru"]);
const CRITERIA = new Set([
  "official_source_review",
  "scope_applicability_review",
  "student_data_minimization_review",
  "access_control_review",
  "qualified_counsel_review",
]);
const ENTRY_STATUSES = new Set([
  "source_checked", "change_detected", "source_unavailable",
  "operator_reviewed", "counsel_reviewed", "not_applicable",
]);
const DECISIONS = new Set(["pending_human_review", "confirmed", "rejected", "not_applicable"]);
const PRIORITIES = new Set(["unassessed", "advisory", "significant", "critical"]);
const APPLICABILITY = new Set(["applicable", "not_applicable", "unknown"]);
const REASONS = new Set(["scope_declared", "no_relevant_data", "outside_release_scope", "undetermined"]);

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function validTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) return false;
  return Number.isFinite(Date.parse(value)) && new Date(value).toISOString() ===
    (value.includes(".") ? value : value.replace("Z", ".000Z"));
}

function hasTrustedHumanDecision(entry, verifier) {
  if (typeof verifier !== "function") return false;
  try { return verifier(entry) === true; } catch { return false; }
}

function safeSourceUrl(value) {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && OFFICIAL_HOSTS.has(url.hostname.toLowerCase()) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function canonicalEntry(input, previousEntryHash) {
  return {
    schema_version: 1,
    scope: input.scope,
    revision: input.revision,
    criterion_id: input.criterion_id,
    source_url: input.source_url,
    checked_at: input.checked_at,
    status: input.status,
    priority: input.priority,
    decision: input.decision,
    previous_entry_hash: previousEntryHash,
  };
}

export function verifyLegalArchive(archive = []) {
  if (!Array.isArray(archive) || archive.length > 20_000) return false;
  let previous = null;
  for (const entry of archive) {
    const allowedKeys = ["schema_version", "scope", "revision", "criterion_id", "source_url", "checked_at",
      "status", "priority", "decision", "previous_entry_hash", "entry_hash"];
    if (!entry || Object.keys(entry).length !== allowedKeys.length || Object.keys(entry).some((key) => !allowedKeys.includes(key)) ||
        entry.schema_version !== 1 || !SCOPES.has(entry.scope) ||
        !SHA.test(entry.revision || "") || !CRITERIA.has(entry.criterion_id) ||
        !safeSourceUrl(entry.source_url) || !validTimestamp(entry.checked_at) ||
        !ENTRY_STATUSES.has(entry.status) || !PRIORITIES.has(entry.priority) ||
        !DECISIONS.has(entry.decision) || entry.previous_entry_hash !== previous ||
        !ENTRY_SHA.test(entry.entry_hash || "")) return false;
    const supplied = entry.entry_hash;
    const body = canonicalEntry(entry, entry.previous_entry_hash);
    if (hash(body) !== supplied) return false;
    previous = supplied;
  }
  return true;
}

/**
 * Returns a legal-priority recommendation only from exact-scope/revision entries
 * with a separately verified human decision. Technical path signals and catalog
 * hashes must use the consultation module's technical triage instead.
 */
function verifiedPriorityReviewer(entry, verifyReviewer) {
  if (typeof verifyReviewer !== "function") return null;
  try {
    const result = verifyReviewer(entry);
    const expectedRole = entry.status === "counsel_reviewed" ? "qualified_counsel" : "operator";
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        Object.keys(result).sort().join(",") !== "reviewer_key_hash,role,verified" ||
        result.verified !== true || result.role !== expectedRole ||
        !ENTRY_SHA.test(result.reviewer_key_hash || "")) return null;
    return Object.freeze({ role: result.role, reviewer_key_hash: result.reviewer_key_hash });
  } catch { return null; }
}

export function assessLegalRiskPriority({ scope, revision, archive = [], verifyReviewer } = {}) {
  if (!SCOPES.has(scope) || !SHA.test(revision || "") || !verifyLegalArchive(archive)) {
    throw new Error("Legal priority input is invalid.");
  }
  const verified = archive.flatMap((entry) => {
    const reviewer = verifiedPriorityReviewer(entry, verifyReviewer);
    if (!reviewer) return [];
    return [{ entry, reviewer }];
  }).filter(({ entry }) =>
    entry.scope === scope && entry.revision === revision && entry.decision === "confirmed" &&
    ["operator_reviewed", "counsel_reviewed"].includes(entry.status)
  );
  const latestByCriterion = new Map();
  for (const record of verified) {
    const previous = latestByCriterion.get(record.entry.criterion_id);
    if (!previous || Date.parse(record.entry.checked_at) >= Date.parse(previous.entry.checked_at)) {
      latestByCriterion.set(record.entry.criterion_id, record);
    }
  }
  const latest = [...latestByCriterion.values()];
  const source = latestByCriterion.get("official_source_review");
  const counsel = latestByCriterion.get("qualified_counsel_review");
  const sourceCritical = source?.entry.priority === "critical" && source.entry.status === "operator_reviewed" &&
    source.reviewer.role === "operator";
  const counselCritical = counsel?.entry.priority === "critical" && counsel.entry.status === "counsel_reviewed" &&
    counsel.reviewer.role === "qualified_counsel";
  const independentReviewers = sourceCritical && counselCritical &&
    source.reviewer.reviewer_key_hash !== counsel.reviewer.reviewer_key_hash;
  const hasCriticalSignal = latest.some(({ entry }) => entry.priority === "critical");
  const criticalPending = hasCriticalSignal && !independentReviewers;

  if (independentReviewers) {
    return Object.freeze({
      scope, revision, priority: "critical", status: "human_confirmed",
      verified_criteria: Object.freeze([source.entry.criterion_id, counsel.entry.criterion_id]),
      reviewers_independent: true,
      recommended_action: "urgent_operator_escalation_and_hold_affected_unverified_release",
      release_gate: "hold_affected_unverified_release_until_owner_decision",
      legal_opinion: false, release_authority: false,
    });
  }
  if (criticalPending) {
    return Object.freeze({
      scope, revision, priority: "unassessed", status: "critical_confirmation_pending",
      verified_criteria: Object.freeze(latest.filter(({ entry }) => entry.priority === "critical").map(({ entry }) => entry.criterion_id)),
      reviewers_independent: false,
      recommended_action: "urgent_operator_escalation_for_independent_priority_review",
      release_gate: "hold_affected_unverified_release_until_priority_review",
      legal_opinion: false, release_authority: false,
    });
  }
  const confirmedPriorities = latest.map(({ entry }) => entry.priority);
  if (confirmedPriorities.includes("significant")) {
    return Object.freeze({
      scope, revision, priority: "significant", status: "human_confirmed",
      verified_criteria: Object.freeze(latest.filter(({ entry }) => entry.priority === "significant").map(({ entry }) => entry.criterion_id)),
      recommended_action: "route_bounded_remediation_to_boss_with_QA_acceptance_and_operator_set_urgency",
      release_gate: "review_required_for_affected_scope",
      legal_opinion: false, release_authority: false,
    });
  }
  if (confirmedPriorities.includes("advisory")) {
    return Object.freeze({
      scope, revision, priority: "advisory", status: "human_confirmed",
      verified_criteria: Object.freeze(latest.filter(({ entry }) => entry.priority === "advisory").map(({ entry }) => entry.criterion_id)),
      recommended_action: "advisory_only_no_release_block",
      release_gate: "no_priority_gate_from_advisory_evidence",
      legal_opinion: false, release_authority: false,
    });
  }
  return Object.freeze({
    scope, revision, priority: "unassessed", status: "human_priority_evidence_unavailable",
    verified_criteria: Object.freeze([]),
    recommended_action: "obtain_exact_scope_revision_human_review_before_claiming_legal_priority",
    release_gate: "not_authorized_by_legal_evidence",
    legal_opinion: false, release_authority: false,
  });
}

// Returns a new snapshot. The hash chain detects accidental edits but does not
// authenticate an operator/counsel identity or authorize any release action.
export function appendLegalArchiveEntry(archive = [], input = {}) {
  if (!verifyLegalArchive(archive)) throw new Error("Legal archive integrity check failed.");
  const expected = new Set([
    "scope", "revision", "criterion_id", "source_url", "checked_at", "status", "priority", "decision",
  ]);
  if (!input || Object.keys(input).some((key) => !expected.has(key)) || Object.keys(input).length !== expected.size) {
    throw new Error("Legal archive entry has unknown or missing fields.");
  }
  if (!SCOPES.has(input.scope) || !SHA.test(input.revision || "") || !CRITERIA.has(input.criterion_id) ||
      !safeSourceUrl(input.source_url) || !validTimestamp(input.checked_at) ||
      !ENTRY_STATUSES.has(input.status) || !PRIORITIES.has(input.priority) || !DECISIONS.has(input.decision)) {
    throw new Error("Legal archive entry is invalid.");
  }
  if ((input.status === "not_applicable" && (input.decision !== "not_applicable" || input.priority !== "unassessed")) ||
      (input.status === "source_unavailable" && input.decision === "confirmed")) {
    throw new Error("Legal archive status and decision do not match.");
  }
  if ((input.status === "counsel_reviewed") !== (input.criterion_id === "qualified_counsel_review" && input.decision === "confirmed")) {
    if (input.status === "counsel_reviewed" || input.criterion_id === "qualified_counsel_review" && input.decision === "confirmed") {
      throw new Error("Qualified counsel evidence must match the counsel criterion.");
    }
  }
  const body = canonicalEntry(input, archive.at(-1)?.entry_hash || null);
  const entry = Object.freeze({ ...body, entry_hash: hash(body) });
  if (archive.some((existing) => existing.entry_hash === entry.entry_hash ||
      ["scope", "revision", "criterion_id", "source_url", "checked_at", "status", "priority", "decision"]
        .every((key) => existing[key] === input[key]))) return archive;
  return Object.freeze([...archive, entry]);
}

export function evaluateLegalReadiness({ scope, revision, criteria = [], archive = [], verifyHumanDecision } = {}) {
  if (!SCOPES.has(scope) || !SHA.test(revision || "") || !verifyLegalArchive(archive) ||
      !Array.isArray(criteria) || criteria.length > CRITERIA.size) {
    throw new Error("Legal readiness input is invalid.");
  }
  const seen = new Set();
  const applicable = [];
  let unresolvedApplicability = false;
  const pendingApplicability = [];
  for (const criterion of criteria) {
    if (!criterion || Object.keys(criterion).some((key) => !["criterion_id", "applicability", "reason"].includes(key)) ||
        !CRITERIA.has(criterion.criterion_id) || !APPLICABILITY.has(criterion.applicability) ||
        !REASONS.has(criterion.reason) || seen.has(criterion.criterion_id)) {
      throw new Error("Legal readiness criterion is invalid.");
    }
    seen.add(criterion.criterion_id);
    const reasonMatches = criterion.applicability === "applicable"
      ? criterion.reason === "scope_declared"
      : criterion.applicability === "not_applicable"
        ? ["no_relevant_data", "outside_release_scope"].includes(criterion.reason)
        : criterion.reason === "undetermined";
    if (!reasonMatches) throw new Error("Legal criterion reason does not match applicability.");
    if (criterion.applicability === "unknown") {
      unresolvedApplicability = true;
      pendingApplicability.push(criterion.criterion_id);
    }
    if (criterion.applicability === "not_applicable" && !archive.some((entry) =>
      entry.scope === scope && entry.revision === revision && entry.criterion_id === criterion.criterion_id &&
      entry.status === "not_applicable" && entry.decision === "not_applicable" &&
      hasTrustedHumanDecision(entry, verifyHumanDecision))) {
      unresolvedApplicability = true;
      pendingApplicability.push(criterion.criterion_id);
    }
    if (criterion.applicability === "applicable") applicable.push(criterion);
  }

  const missingCriteria = [...CRITERIA].filter((criterionId) => !seen.has(criterionId));
  if (missingCriteria.length || unresolvedApplicability) {
    return Object.freeze({ scope, revision, status: "not_assessed", readiness_percent: null,
      applicable_criteria: null, verified_criteria: 0,
      pending_criteria: Object.freeze([...new Set([...missingCriteria, ...pendingApplicability])]),
      release_gate: "not_authorized_by_legal_evidence",
      authority: "evidence_summary_only; legal opinion and release approval are not provided" });
  }

  const pending = [];
  let verified = 0;
  for (const criterion of applicable) {
    const evidence = archive.find((entry) => entry.scope === scope && entry.revision === revision &&
      entry.criterion_id === criterion.criterion_id && entry.decision === "confirmed" &&
      hasTrustedHumanDecision(entry, verifyHumanDecision) &&
      ((criterion.criterion_id === "qualified_counsel_review" && entry.status === "counsel_reviewed") ||
       (criterion.criterion_id !== "qualified_counsel_review" && entry.status === "operator_reviewed")));
    if (evidence) verified++;
    else pending.push(criterion.criterion_id);
  }
  const total = applicable.length;
  const percent = total ? Math.round(verified * 100 / total) : null;
  return Object.freeze({
    scope, revision,
    status: total === 0 ? "not_assessed" : pending.length ? "evidence_pending_human_review" : "criteria_evidenced_pending_release_decision",
    readiness_percent: percent,
    applicable_criteria: total,
    verified_criteria: verified,
    pending_criteria: Object.freeze(pending),
    release_gate: "not_authorized_by_legal_evidence",
    authority: "evidence_summary_only; legal opinion and release approval are not provided",
  });
}

export function scopesForLegalAssessment(scope) {
  if (scope === "FAM_CURRENT" || scope === "FAM_RU") return [scope];
  if (scope === "SHARED") return ["FAM_CURRENT", "FAM_RU"];
  throw new Error("Legal assessment requires an explicit product scope.");
}
