import test from "node:test";
import assert from "node:assert/strict";
import { buildDevelopmentAdvisor, renderDevelopmentAdvisor } from "../../scripts/fam-development-advisor.mjs";


test("advisor asks for a proposal only after six consecutive aggregate snapshots", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${String(27 - i).padStart(2, "0")}`,
    generated_at: `2026-11-${String(27 - i).padStart(2, "0")}T06:00:00Z`,
    active_listings_band: i < 3 ? "5_9" : "10_24",
    new_listings_24h_band: i < 3 ? "suppressed" : "5_9",
    pending_council_ideas_band: i < 3 ? "10_24" : "5_9",
  }));
  const result = buildDevelopmentAdvisor(rows, { now: Date.parse("2026-11-27T07:00:00Z") });
  assert.equal(result.state, "confirmed");
  assert.equal(result.proposals.length, 2);
  assert.equal(result.proposals[0].key, "review_listing_discovery");
  assert.equal(result.proposals[0].authority, "recommendation_only");
  assert.equal(result.proposals[0].scope, "FAM_CURRENT");
  assert.equal(result.proposals[0].design_brief.status, "proposal_only");
  assert.equal(result.proposals[0].design_brief.priority, "advisory");
  assert.ok(result.proposals[0].design_brief.options.some((item) => item.includes("макет")));
  assert.ok(result.proposals[0].design_brief.acceptance_checks.some((item) => item.includes("независимую QA")));
  assert.match(renderDevelopmentAdvisor(result), /UX-задание:/);
  assert.match(renderDevelopmentAdvisor(result), /Критерии:/);
  assert.match(renderDevelopmentAdvisor(result), /Ожидаемая польза \(не подтверждённая\): Потенциально упростить поиск и размещение объявлений/);
  assert.match(renderDevelopmentAdvisor(result), /Затраты: Проверка гипотезы и макета без нового сервиса; трудоёмкость реализации не оценивалась\./);
  assert.match(renderDevelopmentAdvisor(result), /гипотеза/);
  assert.equal(result.proposals[1].key, "review_idea_feedback_loop");
  assert.equal(result.proposals[1].authority, "recommendation_only");
  assert.ok(result.proposals.every((proposal) =>
    typeof proposal.expected_benefit === "string" && proposal.expected_benefit.length > 0 &&
    typeof proposal.design_brief.cost === "string" && proposal.design_brief.cost.length > 0));
  assert.match(renderDevelopmentAdvisor(result), /Потенциально сделать состояние идеи и ожидаемый следующий шаг понятнее/);
  assert.doesNotMatch(renderDevelopmentAdvisor(result), /undefined|null/);
  assert.match(renderDevelopmentAdvisor(result), /не менее пяти школ/);
});

test("advisor reports partial data when privacy suppression blocks an idea trend", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${String(27 - i).padStart(2, "0")}`,
    generated_at: `2026-11-${String(27 - i).padStart(2, "0")}T06:00:00Z`,
    active_listings_band: "10_24",
    new_listings_24h_band: "suppressed",
    pending_council_ideas_band: i < 3 ? "suppressed" : "5_9",
  }));
  const result = buildDevelopmentAdvisor(rows, { now: Date.parse("2026-11-27T07:00:00Z") });
  assert.equal(result.state, "partial_data");
  assert.equal(result.idea_data_state, "partial");
  assert.deepEqual(result.proposals, []);
});

test("advisor labels missing or privacy-suppressed idea aggregates as partial data", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${String(27 - i).padStart(2, "0")}`,
    generated_at: `2026-11-${String(27 - i).padStart(2, "0")}T06:00:00Z`,
    active_listings_band: "10_24",
    new_listings_24h_band: "suppressed",
    pending_council_ideas_band: i === 2 ? "unknown" : i === 1 ? "suppressed" : "5_9",
  }));
  const result = buildDevelopmentAdvisor(rows, { now: Date.parse("2026-11-27T07:00:00Z") });
  assert.equal(result.state, "partial_data");
  assert.equal(result.reason, "insufficient_idea_aggregate");
  assert.equal(result.idea_data_state, "partial");
  assert.match(renderDevelopmentAdvisor(result), /не считается подтверждённым отсутствием сигнала/);
  assert.match(renderDevelopmentAdvisor(result), /гипотеза по этому направлению не подтверждается/);
});

test("advisor emits no product hypothesis for missing, stale, gapped or malformed data", () => {
  assert.equal(buildDevelopmentAdvisor([]).state, "no_data");
  const stale = Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${String(27 - i).padStart(2, "0")}`,
    generated_at: "2026-11-20T06:00:00Z", active_listings_band: "10_24", new_listings_24h_band: "suppressed",
    pending_council_ideas_band: "none",
  }));
  assert.equal(buildDevelopmentAdvisor(stale, { now: Date.parse("2026-11-27T07:00:00Z") }).proposals.length, 0);
  assert.equal(buildDevelopmentAdvisor(stale, { now: Date.parse("2026-11-27T07:00:00Z") }).latest_generated_at,
    "2026-11-20T06:00:00.000Z");
  assert.equal(buildDevelopmentAdvisor(stale.map(row => ({ ...row, generated_at: "2026-12-17T06:00:00Z" })),
    { now: Date.parse("2026-12-17T07:00:00Z") }).reason, "stale_snapshot");
  assert.equal(buildDevelopmentAdvisor([{ report_date: "bad", active_listings_band: "forbidden" }]).state, "no_data");
  const incomplete = Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${String(27 - i).padStart(2, "0")}`,
    generated_at: `2026-11-${String(27 - i).padStart(2, "0")}T06:00:00Z`,
    active_listings_band: i === 0 ? "unknown" : "suppressed",
    new_listings_24h_band: "suppressed",
    pending_council_ideas_band: "none",
  }));
  const result = buildDevelopmentAdvisor(incomplete, { now: Date.parse("2026-11-27T07:00:00Z") });
  assert.equal(result.state, "no_data");
  assert.equal(result.reason, "incomplete_aggregate");
  assert.equal(buildDevelopmentAdvisor(Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${String(27 - i).padStart(2, "0")}`,
    generated_at: `2026-11-${String(27 - i).padStart(2, "0")}T06:00:00Z`,
    active_listings_band: "10_24", new_listings_24h_band: "none", pending_council_ideas_band: "none",
  })), { now: Date.parse("2026-11-27T07:00:00Z") }).state, "no_data");
});

test("control tower distinguishes missing, partial and confirmed advisor evidence", async () => {
  const { summarizeStaffCoverage, makeReport } = await import("../../scripts/fam-agent-governance.mjs");
  const rows = Array.from({ length: 6 }, (_, i) => ({
    report_date: `2026-11-${27 - i}`, generated_at: `2026-11-${27 - i}T06:00:00Z`,
    active_listings_band: i < 3 ? "5_9" : "10_24",
    new_listings_24h_band: i < 3 ? "suppressed" : "5_9",
    pending_council_ideas_band: i < 3 ? "10_24" : "5_9",
  }));
  const advisor = buildDevelopmentAdvisor(rows, { now: Date.parse("2026-11-27T07:00:00Z") });
  const role = (options) => summarizeStaffCoverage(options).find((item) => item.key === "development_advisor");
  assert.equal(role({}).status, "no_data");
  assert.equal(role({ developmentAdvisor: advisor, developmentAdvisorLink: "unavailable" }).status, "no_data");
  assert.equal(role({ developmentAdvisor: advisor, developmentAdvisorLink: "connected" }).status, "evidence_found");
  assert.match(makeReport({ developmentAdvisor: advisor }), /Советник по развитию/);
});

test("advisor bridge rejects extra fields and non-banded counts", async () => {
  const { validateDevelopmentAdvisorResponse } = await import("../../scripts/fam-governance-bridge.mjs");
  const row = { report_date: "2026-11-27", generated_at: "2026-11-27T06:00:00Z",
    active_listings_band: "5_9", new_listings_24h_band: "suppressed", pending_council_ideas_band: "none" };
  assert.deepEqual(validateDevelopmentAdvisorResponse({ ok: true, snapshots: [row] }), [row]);
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...row, school_id: "synthetic" }] }));
  assert.throws(() => validateDevelopmentAdvisorResponse({ ok: true, snapshots: [{ ...row, active_listings_band: 2 }] }));
});
