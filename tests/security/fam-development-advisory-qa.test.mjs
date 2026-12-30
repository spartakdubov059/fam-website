import test from "node:test";
import assert from "node:assert/strict";
import { buildDevelopmentAdvisor } from "../../supabase/functions/_shared/fam-development-advisor.mjs";
import { verifyDevelopmentAdvisory } from "../../supabase/functions/_shared/fam-development-advisory-qa.mjs";

const now = Date.parse("2026-12-27T07:00:00Z");
function rows(mode) {
  return Array.from({ length: 6 }, (_, i) => ({
    report_date: "2026-12-" + String(27 - i),
    generated_at: "2026-12-" + String(27 - i) + "T06:00:00Z",
    active_listings_band: mode === "drop" && i >= 3 ? "10_24" : "5_9",
    new_listings_24h_band: mode === "drop" && i >= 3 ? "5_9" : "suppressed",
    pending_council_ideas_band: mode === "drop" ? (i < 3 ? "10_24" : "5_9") :
      mode === "partial" ? "suppressed" : "none",
  }));
}

test("independent advisor QA checks observed, absent and suppressed signals", () => {
  for (const [mode, state, keys] of [
    ["drop", "confirmed", ["review_listing_discovery", "review_idea_feedback_loop"]],
    ["steady", "checked_no_signal", []], ["partial", "partial_data", []],
  ]) {
    const input = rows(mode);
    const advice = buildDevelopmentAdvisor(input, { now });
    assert.equal(advice.state, state);
    assert.deepEqual(advice.proposals.map(p => p.key), keys);
    assert.equal(verifyDevelopmentAdvisory(input, advice, { now }), true);
  }
  assert.equal(verifyDevelopmentAdvisory([], buildDevelopmentAdvisor([], { now }), { now }), true);
});

test("independent advisor QA rejects invented, omitted and unauthorized recommendations", () => {
  const input = rows("drop");
  const advice = buildDevelopmentAdvisor(input, { now });
  for (const bad of [
    { ...advice, proposals: advice.proposals.slice(1) },
    { ...advice, proposals: [advice.proposals[0], advice.proposals[0]] },
    { ...advice, proposals: [{ ...advice.proposals[0], authority: "release" }, advice.proposals[1]] },
    { ...advice, proposals: [{ ...advice.proposals[0], scope: "FAM_RU" }, advice.proposals[1]] },
    { ...advice, state: "checked_no_signal", proposals: [] },
    { ...advice, state: "no_data" },
  ]) assert.throws(() => verifyDevelopmentAdvisory(input, bad, { now }), /qa_failed/);
  assert.throws(() => verifyDevelopmentAdvisory(rows("steady"), advice, { now }), /qa_failed/);
  assert.throws(() => verifyDevelopmentAdvisory(input, advice, { now: now + 5 * 86400000 }), /qa_failed/);
  assert.throws(() => verifyDevelopmentAdvisory([input[0], ...input.slice(0, 5)], advice, { now }), /qa_failed/);
});

test("advisor QA rejects hidden signals and altered evidence or instructions", () => {
  const input = rows("drop");
  const advice = buildDevelopmentAdvisor(input, { now });
  const empty = buildDevelopmentAdvisor([], { now });
  for (const bad of [
    empty,
    { ...advice, latest_generated_at: "2020-01-01T00:00:00.000Z" },
    { ...advice, proposals: [{ ...advice.proposals[0], title: "Unapproved instruction" }, advice.proposals[1]] },
    { ...advice, proposals: [{ ...advice.proposals[0], evidence: { ...advice.proposals[0].evidence,
      previous_active_listings_bands: ["25_plus"] } }, advice.proposals[1]] },
    { ...advice, proposals: [{ ...advice.proposals[0], design_brief: {
      ...advice.proposals[0].design_brief, options: ["Unapproved action"] } }, advice.proposals[1]] },
  ]) assert.throws(() => verifyDevelopmentAdvisory(input, bad, { now }), /qa_failed/);
});

test("advisor QA distinguishes missing, stale, gapped and incomplete snapshots", () => {
  const gap = rows("steady"); gap[2] = { ...gap[2], report_date: "2026-12-18", generated_at: "2026-12-18T06:00:00Z" };
  const incomplete = rows("steady"); incomplete[0].active_listings_band = "unknown";
  for (const [input, at, reason] of [
    [[], now, "insufficient_history"], [rows("steady"), now + 5 * 86400000, "stale_snapshot"],
    [gap, now, "gapped_history"], [incomplete, now, "incomplete_aggregate"],
  ]) {
    const advice = buildDevelopmentAdvisor(input, { now: at });
    assert.equal(advice.reason, reason);
    assert.equal(verifyDevelopmentAdvisory(input, advice, { now: at }), true);
    assert.throws(() => verifyDevelopmentAdvisory(input, { ...advice, reason: "invented" }, { now: at }), /qa_failed/);
  }
});

test("advisor and independent QA reject comparison rows with mismatched UTC dates", () => {
  const valid = rows("drop");
  const previouslyPlausible = buildDevelopmentAdvisor(valid, { now });
  assert.equal(previouslyPlausible.state, "confirmed");
  for (const index of [0, 2, 5]) {
    const inconsistent = valid.map((row, i) => i === index
      ? { ...row, generated_at: "2026-12-26T23:00:00Z" } : row);
    const result = buildDevelopmentAdvisor(inconsistent, { now });
    assert.equal(result.reason, "inconsistent_snapshot_dates");
    assert.equal(result.proposals.length, 0);
    assert.equal(verifyDevelopmentAdvisory(inconsistent, result, { now }), true);
    assert.throws(() => verifyDevelopmentAdvisory(inconsistent, previouslyPlausible, { now }), /qa_failed/);
  }
  const offset = valid.map(row => ({ ...row, generated_at: row.report_date + "T08:00:00+02:00" }));
  const result = buildDevelopmentAdvisor(offset, { now });
  assert.equal(result.state, "confirmed");
  assert.equal(verifyDevelopmentAdvisory(offset, result, { now }), true);
});
