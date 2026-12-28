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
