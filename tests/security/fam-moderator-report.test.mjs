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
  assert.match(renderModerationStatus(summary, "connected", Date.parse(summary.generated_at)), /синтетические проверки/);
  assert.match(renderModerationStatus(summary, "unavailable"), /результат неизвестен/);
});

test("moderator runs only bounded local synthetic checks and exposes coverage gaps", async () => {
  const { runModeratorSyntheticQa, formatModeratorSyntheticQa } = await import("../../scripts/fam-moderator-synthetic-qa.mjs");
  const now=Date.parse(summary.generated_at);
  const local=runModeratorSyntheticQa(summary,now);
  assert.equal(local.state,"local_checks_passed");
  assert.equal(local.release_authorized,false);
  assert.deepEqual(local.cases,[{category:"targeted_harassment",state:"passed"}]);
  const mixed=runModeratorSyntheticQa({...summary,categories:[...summary.categories,
    {category:"unsafe_image",severity:"high",count_bucket:"5_9"}]},now);
  assert.equal(mixed.state,"partial");
  assert.equal(mixed.cases[1].state,"not_covered");
  assert.match(formatModeratorSyntheticQa(mixed),/визуальной модерации не подтверждено/);
  assert.equal(runModeratorSyntheticQa(summary,now,{findLocalPolicyFlag:()=>null,containsContactData:()=>false}).state,"failed");
  assert.equal(runModeratorSyntheticQa(summary,now+49*3600000).state,"stale");
  assert.equal(runModeratorSyntheticQa({...summary,total_bucket:"suppressed",categories:[]},now).state,"insufficient_data");
  assert.equal(runModeratorSyntheticQa({...summary,raw:"private"},now).state,"unavailable");
});

test("moderator report distinguishes local lexical checks from unsupported categories", async () => {
  const { runModeratorSyntheticQa } = await import("../../scripts/fam-moderator-synthetic-qa.mjs");
  const now=Date.parse(summary.generated_at);
  const categories=["targeted_harassment","hate_or_discrimination","threat_or_intimidation"]
    .map(category=>({category,severity:"high",count_bucket:"5_9"}));
  const result=runModeratorSyntheticQa({...summary,categories},now);
  assert.equal(result.state,"local_checks_passed");
  assert.equal(result.cases.length,3);
  const image=runModeratorSyntheticQa({...summary,categories:[{category:"personal_data_in_image",
    severity:"high",count_bucket:"5_9"}]},now);
  assert.equal(image.state,"partial");
  assert.equal(image.cases[0].state,"not_covered");
  assert.match(renderModerationStatus(summary,"connected",now),/локальные проверки пройдены/);
  const staleReport=renderModerationStatus(summary,"connected",now+49*3600000);
  assert.match(staleReport,/агрегат устарел/);
  assert.doesNotMatch(staleReport,/Рекомендации для Испытателя|targeted_harassment/);
});
