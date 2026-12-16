import test from "node:test";
import assert from "node:assert/strict";
import { validateModerationSummaryResponse } from "../../scripts/fam-governance-bridge.mjs";
import { buildModeratorRecommendations, renderModerationStatus, summarizeStaffCoverage } from "../../scripts/fam-agent-governance.mjs";

const summary = {
  generated_at: "2026-12-17T04:00:00Z",
  total_bucket: "5_9",
  categories: [{ category: "targeted_harassment", severity: "medium", count_bucket: "5_9" }],
};

test("moderation aggregate accepts only bounded categories without identifiers", () => {
  assert.deepEqual(validateModerationSummaryResponse({ ok: true, summary }), summary);
  for (const invalid of [
    { ...summary, user_id: "synthetic" },
    { ...summary, total_bucket: "suppressed" },
    { ...summary, categories: [{ ...summary.categories[0], school_id: "synthetic" }] },
    { ...summary, categories: [summary.categories[0], summary.categories[0]] },
    { ...summary, categories: [{ ...summary.categories[0], category: "free text" }] },
  ]) assert.throws(() => validateModerationSummaryResponse({ ok: true, summary: invalid }));
});

test("suppressed or unavailable evidence never produces QA guidance", () => {
  const suppressed = { ...summary, total_bucket: "suppressed", categories: [] };
  assert.deepEqual(buildModeratorRecommendations(suppressed), []);
  const role = (options) => summarizeStaffCoverage(options).find((row) => row.key === "moderator");
  assert.equal(role({ moderationSummary: suppressed, moderationLink: "connected" }).status, "no_data");
  assert.equal(role({ moderationSummary: summary, moderationLink: "unavailable" }).status, "no_data");
  assert.equal(role({ moderationSummary: summary, moderationLink: "connected" }).status, "evidence_found");
  assert.equal(buildModeratorRecommendations(summary).length, 1);
  assert.match(renderModerationStatus(summary, "connected"), /синтетические проверки/);
  assert.match(renderModerationStatus(summary, "unavailable"), /результат неизвестен/);
});
