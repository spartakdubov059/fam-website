// Independent, deterministic review of the advisor's aggregate-derived claims.
// This verifies recommendations only; it cannot approve code or a release.
const ranks = Object.freeze({ suppressed: 1, "5_9": 2, "10_24": 3, "25_plus": 4 });
const ideaRanks = Object.freeze({ none: 0, "5_9": 1, "10_24": 2, "25_plus": 3 });
const day = 86_400_000;
const own = (map, key) => typeof key === "string" && Object.hasOwn(map, key);

export function verifyDevelopmentAdvisory(rows, result, { now = Date.now() } = {}) {
  const fail = () => { throw new Error("development_advisory_qa_failed"); };
  if (!result || !Array.isArray(result.proposals) || result.proposals.length > 2) fail();
  // No-data results make no product claim and cannot authorize a change.
  if (result.state === "no_data") {
    if (result.proposals.length) fail();
    return true;
  }
  if (!["confirmed", "checked_no_signal", "partial_data"].includes(result.state) ||
      !Array.isArray(rows) || rows.length < 6 || rows.length > 14) fail();
  const dates = new Set();
  for (const row of rows) {
    if (!row || typeof row.report_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.report_date)) fail();
    const date = Date.parse(row.report_date + "T00:00:00Z");
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== row.report_date ||
        dates.has(row.report_date) || !Number.isFinite(Date.parse(row.generated_at))) fail();
    dates.add(row.report_date);
  }
  const recent = [...rows].sort((a, b) => b.report_date.localeCompare(a.report_date)).slice(0, 6);
  const newest = recent[0], generated = Date.parse(newest.generated_at);
  const report = Date.parse(newest.report_date + "T00:00:00Z");
  if (generated > now + 300_000 || now - generated > 2 * day || report > now + day ||
      now - report > 3 * day || result.latest_report_date !== newest.report_date ||
      result.snapshot_count !== 6) fail();
  for (let i = 0; i < 6; i++) {
    const row = recent[i];
    if (Date.parse(row.report_date + "T00:00:00Z") !== report - i * day ||
        !own(ranks, row.active_listings_band) || !own(ranks, row.new_listings_24h_band) ||
        !(own(ideaRanks, row.pending_council_ideas_band) ||
          ["unknown", "suppressed"].includes(row.pending_council_ideas_band))) fail();
  }
  const sum = (start, key, map) => recent.slice(start, start + 3).reduce((n, row) => n + map[row[key]], 0);
  const expected = [];
  const oldActive = sum(3, "active_listings_band", ranks);
  const oldNew = sum(3, "new_listings_24h_band", ranks);
  if ((oldActive >= 9 && oldActive - sum(0, "active_listings_band", ranks) >= 3) ||
      (oldNew >= 6 && sum(0, "new_listings_24h_band", ranks) <= 3)) {
    expected.push("review_listing_discovery");
  }
  const completeIdeas = recent.every(row => own(ideaRanks, row.pending_council_ideas_band));
  if (completeIdeas && sum(3, "pending_council_ideas_band", ideaRanks) < 6 &&
      sum(0, "pending_council_ideas_band", ideaRanks) >= 6) expected.push("review_idea_feedback_loop");
  const expectedState = expected.length ? "confirmed" : completeIdeas ? "checked_no_signal" : "partial_data";
  if (result.state !== expectedState || result.proposals.length !== expected.length) fail();
  for (let i = 0; i < expected.length; i++) {
    const proposal = result.proposals[i];
    if (proposal?.key !== expected[i] || proposal.scope !== "FAM_CURRENT" ||
        proposal.authority !== "recommendation_only" || proposal.design_brief?.status !== "proposal_only") fail();
  }
  return true;
}
