// Independent, deterministic review of the advisor's aggregate-derived claims.
// This verifies recommendations only; it cannot approve code or a release.
import { developmentBriefs } from "./fam-development-advisor.mjs";
const ranks = Object.freeze({ suppressed: 1, "5_9": 2, "10_24": 3, "25_plus": 4 });
const ideaRanks = Object.freeze({ none: 0, "5_9": 1, "10_24": 2, "25_plus": 3 });
const day = 86_400_000;
const own = (map, key) => typeof key === "string" && Object.hasOwn(map, key);
// Compare against the bounded expected shape, including every approved text
// field. Extra fields and substituted advice must never reach the owner.
function matches(actual, expected) {
  if (expected === null || typeof expected !== "object") return actual === expected;
  if (!actual || typeof actual !== "object" || Array.isArray(actual) !== Array.isArray(expected)) return false;
  const keys = Object.keys(expected);
  return Object.keys(actual).length === keys.length &&
    keys.every(key => Object.hasOwn(actual, key) && matches(actual[key], expected[key]));
}

// Independently determine whether an empty result is justified. Invalid input
// rows are excluded under the same public input contract as the producer.
function emptyReason(rows, now) {
  const safe = [], seen = new Set();
  if (Array.isArray(rows) && rows.length <= 14) for (const row of rows) {
    if (!row || typeof row.report_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.report_date) ||
        seen.has(row.report_date) || !Number.isFinite(Date.parse(row.report_date + "T00:00:00Z")) ||
        new Date(row.report_date + "T00:00:00Z").toISOString().slice(0, 10) !== row.report_date ||
        !["unknown","suppressed","5_9","10_24","25_plus"].includes(row.active_listings_band) ||
        !["unknown","suppressed","5_9","10_24","25_plus"].includes(row.new_listings_24h_band) ||
        !["unknown","none","suppressed","5_9","10_24","25_plus"].includes(row.pending_council_ideas_band) ||
        typeof row.generated_at !== "string" || !Number.isFinite(Date.parse(row.generated_at))) continue;
    seen.add(row.report_date);
    safe.push(row);
  }
  safe.sort((a,b) => b.report_date.localeCompare(a.report_date));
  const latest = safe[0];
  const result = reason => ({ reason, snapshot_count: safe.length,
    latest_report_date: latest?.report_date || null,
    latest_generated_at: latest ? new Date(latest.generated_at).toISOString() : null });
  if (safe.length < 6) return result("insufficient_history");
  const generated = Date.parse(latest.generated_at), date = Date.parse(latest.report_date + "T00:00:00Z");
  if (generated > now + 300_000 || now - generated > 2 * day || date > now + day || now - date > 3 * day)
    return result("stale_snapshot");
  if (safe.slice(0,6).some(row => new Date(row.generated_at).toISOString().slice(0,10) !== row.report_date ||
      Date.parse(row.generated_at) > now + 300_000)) return result("inconsistent_snapshot_dates");
  for (let i=1; i<6; i++)
    if (Date.parse(safe[i].report_date + "T00:00:00Z") !== date - i * day) return result("gapped_history");
  if (safe.slice(0,6).some(row => row.active_listings_band === "unknown" || row.new_listings_24h_band === "unknown"))
    return result("incomplete_aggregate");
  return null;
}

export function verifyDevelopmentAdvisory(rows, result, { now = Date.now() } = {}) {
  const fail = () => { throw new Error("development_advisory_qa_failed"); };
  if (!result || !Array.isArray(result.proposals) || result.proposals.length > 2) fail();
  if (result.state === "no_data") {
    const expected = emptyReason(rows, now);
    if (!expected || result.proposals.length || !matches(result, { state:"no_data", ...expected, proposals:[] })) fail();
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
        new Date(row.generated_at).toISOString().slice(0,10) !== row.report_date ||
        Date.parse(row.generated_at) > now + 300_000 ||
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
  const reason = expected.length ? "aggregate_change_detected" : completeIdeas ? "no_threshold_crossed" : "insufficient_idea_aggregate";
  if (result.state !== expectedState || result.reason !== reason ||
      result.idea_data_state !== (completeIdeas ? "complete" : "partial") ||
      result.latest_generated_at !== new Date(newest.generated_at).toISOString() ||
      Object.keys(result).length !== 7 || result.proposals.length !== expected.length) fail();
  for (let i = 0; i < expected.length; i++) {
    const proposal = result.proposals[i];
    const bands = key => ({ previous: [...new Set(recent.slice(3).map(row => row[key]))],
      recent: [...new Set(recent.slice(0,3).map(row => row[key]))] });
    const active = bands("active_listings_band"), listings = bands("new_listings_24h_band");
    const ideas = bands("pending_council_ideas_band");
    const evidence = expected[i] === "review_listing_discovery" ? {
      snapshots:6, previous_active_listings_bands:active.previous, recent_active_listings_bands:active.recent,
      previous_new_listings_24h_bands:listings.previous, recent_new_listings_24h_bands:listings.recent,
      privacy_threshold:"точные показатели меньше пяти скрываются; остальные передаются диапазонами",
    } : { snapshots:6, previous_pending_ideas_bands:ideas.previous, recent_pending_ideas_bands:ideas.recent,
      privacy_threshold:"не менее пяти школ с сигналом; вклад каждой школы ограничен пятью" };
    if (!matches(proposal, { key:expected[i], scope:"FAM_CURRENT", ...developmentBriefs[expected[i]], evidence })) fail();
  }
  return true;
}
