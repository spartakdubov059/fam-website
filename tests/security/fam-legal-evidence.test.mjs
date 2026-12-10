import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  appendLegalArchiveEntry,
  assessLegalRiskPriority,
  evaluateLegalReadiness,
  scopesForLegalAssessment,
  verifyLegalArchive,
} from "../../scripts/fam-legal-evidence.mjs";

const REVISION = "a".repeat(40);
const SOURCE = "https://publication.pravo.gov.ru/document/0001202601010001";
const baseEntry = (overrides = {}) => ({
  scope: "FAM_CURRENT", revision: REVISION, criterion_id: "official_source_review",
  source_url: SOURCE, checked_at: "2026-11-27T04:00:00Z", status: "operator_reviewed",
  priority: "advisory", decision: "confirmed", ...overrides,
});
const criterionIds = ["official_source_review", "scope_applicability_review", "student_data_minimization_review",
  "access_control_review", "qualified_counsel_review"];
const fullCriteria = (overrides = {}) => criterionIds.map((criterion_id) => ({
  criterion_id, applicability: "applicable", reason: "scope_declared", ...(overrides[criterion_id] || {}),
}));

test("archive is append-only, hash chained, idempotent for the same event, and rejects edits", () => {
  const first = appendLegalArchiveEntry([], baseEntry());
  assert.equal(verifyLegalArchive(first), true);
  assert.equal(first[0].previous_entry_hash, null);
  assert.equal(appendLegalArchiveEntry(first, baseEntry()), first);
  const second = appendLegalArchiveEntry(first, baseEntry({
    criterion_id: "scope_applicability_review", checked_at: "2026-11-27T05:00:00Z",
  }));
  assert.equal(second.length, 2);
  assert.equal(second[1].previous_entry_hash, first[0].entry_hash);
  assert.equal(verifyLegalArchive(second), true);
  assert.equal(verifyLegalArchive([{ ...first[0], decision: "rejected" }]), false);
  assert.equal(verifyLegalArchive([{ ...first[0], student_email: "synthetic@example.invalid" }]), false);
});

test("archive accepts only allowlisted public official HTTPS sources and bounded fields", () => {
  assert.throws(() => appendLegalArchiveEntry([], baseEntry({ source_url: "http://publication.pravo.gov.ru/a" })), /invalid/);
  assert.throws(() => appendLegalArchiveEntry([], baseEntry({ source_url: "https://example.org/law" })), /invalid/);
  assert.throws(() => appendLegalArchiveEntry([], baseEntry({ source_url: SOURCE + "?email=x" })), /invalid/);
  assert.throws(() => appendLegalArchiveEntry([], { ...baseEntry(), summary: "student name" }), /unknown or missing fields/);
  assert.throws(() => appendLegalArchiveEntry([], baseEntry({
    criterion_id: "qualified_counsel_review", status: "operator_reviewed", decision: "confirmed",
  })), /Qualified counsel evidence/);
  assert.throws(() => appendLegalArchiveEntry([], baseEntry({
    status: "source_unavailable", decision: "confirmed",
  })), /status and decision/);
});

test("scope readiness is isolated and human evidence is required before counting criteria", () => {
  let current = [];
  for (const [index, criterion_id] of criterionIds.entries()) {
    current = appendLegalArchiveEntry(current, baseEntry({
      criterion_id,
      checked_at: `2026-11-27T04:00:0${index}Z`,
      status: criterion_id === "qualified_counsel_review" ? "counsel_reviewed" : "operator_reviewed",
    }));
  }
  const criteria = fullCriteria();
  const withoutVerifier = evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria, archive: current });
  assert.equal(withoutVerifier.readiness_percent, 0);
  assert.equal(withoutVerifier.status, "evidence_pending_human_review");
  assert.equal(withoutVerifier.release_gate, "not_authorized_by_legal_evidence");
  const knownEntries = new Set(current.map((entry) => entry.entry_hash));
  const verifyExactEntry = (entry) => knownEntries.has(entry.entry_hash);
  const verified = evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria, archive: current, verifyHumanDecision: verifyExactEntry });
  assert.equal(verified.readiness_percent, 100);
  assert.equal(verified.status, "criteria_evidenced_pending_release_decision");
  assert.equal(verified.authority.includes("release approval are not provided"), true);
  const ru = evaluateLegalReadiness({ scope: "FAM_RU", revision: REVISION, criteria, archive: current, verifyHumanDecision: verifyExactEntry });
  assert.equal(ru.readiness_percent, 0);
  const verifierError = evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria, archive: current,
    verifyHumanDecision: () => { throw new Error("unavailable"); } });
  assert.equal(verifierError.verified_criteria, 0);
  assert.equal(verifierError.status, "evidence_pending_human_review");
  assert.deepEqual(scopesForLegalAssessment("SHARED"), ["FAM_CURRENT", "FAM_RU"]);
  assert.throws(() => scopesForLegalAssessment("unknown"), /explicit product scope/);
});

test("unknown applicability and unsupported exclusions produce no readiness percentage", () => {
  const unknown = evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria: fullCriteria({
    official_source_review: { applicability: "unknown", reason: "undetermined" },
  }) });
  assert.equal(unknown.status, "not_assessed");
  assert.equal(unknown.readiness_percent, null);
  assert.ok(unknown.pending_criteria.includes("official_source_review"));
  const falseNA = evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria: fullCriteria({
    official_source_review: { applicability: "not_applicable", reason: "outside_release_scope" },
  }) });
  assert.equal(falseNA.status, "not_assessed");
  assert.equal(falseNA.applicable_criteria, null);
  const incomplete = evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria: [
    { criterion_id: "official_source_review", applicability: "applicable", reason: "scope_declared" },
  ] });
  assert.equal(incomplete.readiness_percent, null);
  assert.equal(incomplete.pending_criteria.length, 4);
  assert.throws(() => evaluateLegalReadiness({ scope: "FAM_CURRENT", revision: REVISION, criteria: fullCriteria({
    official_source_review: { applicability: "applicable", reason: "outside_release_scope" },
  }) }), /reason does not match applicability/);
});

test("counsel review is not inferred from operator review", () => {
  const archive = appendLegalArchiveEntry([], baseEntry({
    criterion_id: "qualified_counsel_review", status: "counsel_reviewed", decision: "confirmed",
  }));
  const result = evaluateLegalReadiness({
    scope: "FAM_CURRENT", revision: REVISION,
    criteria: fullCriteria(),
    archive,
  });
  assert.equal(result.verified_criteria, 0);
  assert.equal(result.readiness_percent, 0);
});

test("critical priority requires exact scope and revision plus independent source and counsel decisions", () => {
  let archive = appendLegalArchiveEntry([], baseEntry({ priority: "critical" }));
  archive = appendLegalArchiveEntry(archive, baseEntry({
    criterion_id: "qualified_counsel_review", status: "counsel_reviewed", priority: "critical",
    checked_at: "2026-11-27T05:00:00Z",
  }));
  const trusted = new Set(archive.map((entry) => entry.entry_hash));
  const result = assessLegalRiskPriority({
    scope: "FAM_CURRENT", revision: REVISION, archive,
    verifyReviewer: (entry) => trusted.has(entry.entry_hash) ? { verified: true, role: entry.status === "counsel_reviewed" ? "qualified_counsel" : "operator", reviewer_key_hash: entry.status === "counsel_reviewed" ? "b".repeat(64) : "c".repeat(64) } : null,
  });
  assert.equal(result.priority, "critical");
  assert.equal(result.status, "human_confirmed");
  assert.deepEqual(result.verified_criteria, ["official_source_review", "qualified_counsel_review"]);
  assert.equal(result.release_gate, "hold_affected_unverified_release_until_owner_decision");
  assert.equal(result.legal_opinion, false);
  assert.equal(result.release_authority, false);
});

test("unverified or partial critical evidence stays unassessed and escalates without a legal conclusion", () => {
  const sourceOnly = appendLegalArchiveEntry([], baseEntry({ priority: "critical" }));
  const noVerifier = assessLegalRiskPriority({ scope: "FAM_CURRENT", revision: REVISION, archive: sourceOnly });
  assert.equal(noVerifier.priority, "unassessed");
  assert.equal(noVerifier.status, "human_priority_evidence_unavailable");

  const trusted = new Set(sourceOnly.map((entry) => entry.entry_hash));
  const pending = assessLegalRiskPriority({
    scope: "FAM_CURRENT", revision: REVISION, archive: sourceOnly,
    verifyReviewer: (entry) => trusted.has(entry.entry_hash) ? { verified: true, role: entry.status === "counsel_reviewed" ? "qualified_counsel" : "operator", reviewer_key_hash: entry.status === "counsel_reviewed" ? "b".repeat(64) : "c".repeat(64) } : null,
  });
  assert.equal(pending.priority, "unassessed");
  assert.equal(pending.status, "critical_confirmation_pending");
  assert.equal(pending.recommended_action, "urgent_operator_escalation_for_independent_priority_review");
  assert.equal(pending.release_gate, "hold_affected_unverified_release_until_priority_review");
  assert.equal(pending.legal_opinion, false);
});

test("legal priority never transfers between product scopes or revisions", () => {
  const otherScope = appendLegalArchiveEntry([], baseEntry({ scope: "FAM_RU", priority: "significant" }));
  const otherRevision = appendLegalArchiveEntry(otherScope, baseEntry({
    revision: "b".repeat(40), priority: "critical", checked_at: "2026-11-27T05:00:00Z",
  }));
  const hashes = new Set(otherRevision.map((entry) => entry.entry_hash));
  const result = assessLegalRiskPriority({
    scope: "FAM_CURRENT", revision: REVISION, archive: otherRevision,
    verifyReviewer: (entry) => hashes.has(entry.entry_hash) ? { verified: true, role: "operator", reviewer_key_hash: "c".repeat(64) } : null,
  });
  assert.equal(result.priority, "unassessed");
  assert.equal(result.status, "human_priority_evidence_unavailable");
  assert.throws(() => assessLegalRiskPriority({
    scope: "FAM_CURRENT", revision: REVISION, archive: [{ ...otherRevision[0], priority: "critical" }],
    verifyReviewer: () => ({ verified: true, role: "operator", reviewer_key_hash: "c".repeat(64) }),
  }), /Legal priority input is invalid/);
});

test("official portal probe is bounded, nonblocking, and does not persist source content", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/fam-legal-consultation-contract.yml", import.meta.url),
    "utf8",
  );
  const probe = workflow.split("      - name: Диагностика официального источника")[1]?.split("\n      - ")[0] || "";
  assert.ok(probe, "diagnostic-only official source probe must be present");
  assert.match(probe, /continue-on-error: true/);
  assert.match(probe, /--max-time 12/);
  assert.match(probe, /publication\.pravo\.gov\.ru\/swagger\/v1\/swagger\.json/);
  assert.match(probe, /GITHUB_STEP_SUMMARY/);
  assert.match(probe, /console\.log\(finding\)/);
  assert.ok(workflow.includes("uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # actions/checkout v7.0.1"));
  assert.match(workflow, /persist-credentials: false/);
  const step = workflow.split("      - name: Диагностика официального источника")[1] || "";
  const runStart = step.indexOf("        run: |");
  assert.notEqual(runStart, -1, "diagnostic step must contain a YAML run block");
  const runLines = step.slice(runStart + "        run: |".length).split("\n").filter((line) => line.trim());
  const contentIndent = runLines[0].match(/^\s*/)?.[0].length ?? 0;
  assert.ok(contentIndent > 0, "run block must have indented content");
  assert.ok(runLines.every((line) => (line.match(/^\s*/)?.[0].length ?? 0) >= contentIndent),
    "no diagnostic command may escape its YAML run block");
  assert.doesNotMatch(probe, /secrets\.|FAM_AGENT_.*TOKEN|supabase|apply_migration/i);
});
