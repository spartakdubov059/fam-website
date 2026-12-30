import test from "node:test";
import assert from "node:assert/strict";
import { requireAggregateCount as count, requireReportDate as date, requireSiteErrorEvents as events } from "../../supabase/functions/fam-agent-worker/aggregate-validation.mjs";

test("missing and malformed counts cannot become zero", () => {
  for (const value of [undefined, null, "", "0", false, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => count(value));
  assert.equal(count(0), 0);
  assert.equal(count(125), 125);
});
test("report dates are bounded valid calendar dates", () => {
  assert.equal(date("2026-12-21"), "2026-12-21");
  for (const value of [null, "", "2026-02-31", "2026-12-21\nprivate"]) assert.throws(() => date(value));
});
test("site summaries accept only unique known codes and numeric counts", () => {
  const valid = {event_code:"js_runtime",page_area:"auth",occurrences:2};
  assert.deepEqual(events([valid]), [valid]);
  assert.deepEqual(events([]), []);
  for (const value of [null, [valid, valid], [{...valid,event_code:"private text"}],
    [{...valid,page_area:"unknown"}], [{...valid,occurrences:null}], Array(21).fill(valid)])
    assert.throws(() => events(value));
});
