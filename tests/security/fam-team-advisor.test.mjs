import test from "node:test";
import assert from "node:assert/strict";
import { buildTeamAdvice } from "../../supabase/functions/_shared/fam-team-advisor.mjs";
const staff = () => ["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"]
  .map(role => ({role,queue_completed_7d:0,queue_failed_7d:0}));
test("team advice requires complete bounded aggregates", () => {
  assert.equal(buildTeamAdvice(null).state,"no_data");
  const rows=staff();
  assert.equal(buildTeamAdvice(rows.slice(1)).state,"no_data");
  assert.equal(buildTeamAdvice([...rows.slice(1),rows[1]]).state,"no_data");
  rows[0].queue_failed_7d=-1;
  assert.equal(buildTeamAdvice(rows).state,"no_data");
  assert.equal(buildTeamAdvice(staff()).state,"no_data");
});
test("advice distinguishes repeat failures from small samples and grants no authority", () => {
  const rows=staff();
  rows[0].queue_failed_7d=2;
  rows[1].queue_completed_7d=10; rows[1].queue_failed_7d=3;
  rows[2].queue_completed_7d=9; rows[2].queue_failed_7d=3;
  const advice=buildTeamAdvice(rows);
  assert.equal(advice.state,"confirmed");
  assert.equal(advice.release_authorized,false);
  assert.deepEqual(advice.proposals.map(p=>p.role),["legal"]);
  assert.equal(advice.proposals[0].reason,"review_repeated_failures");
  rows[2].queue_failed_7d=0;
  assert.equal(buildTeamAdvice(rows).state,"checked_no_signal");
});

test("independent review rejects altered or unsupported team recommendations", async () => {
  const { verifyTeamAdvice, checkedTeamAdvice } = await import("../../supabase/functions/_shared/fam-team-advisor-qa.mjs");
  const { buildDailyTeamAdvice } = await import("../../supabase/functions/_shared/fam-team-advisor.mjs");
  const weekly=staff(); weekly[0].queue_failed_7d=3;
  const daily=weekly.map(r=>({role:r.role,completed_24h:r.queue_completed_7d,failed_or_blocked_24h:r.queue_failed_7d}));
  for (const [rows, advice, window] of [[weekly,buildTeamAdvice(weekly),"weekly"],[daily,buildDailyTeamAdvice(daily),"daily"]]) {
    assert.equal(verifyTeamAdvice(rows,advice,window).state,"confirmed");
    for (const altered of [
      {...advice,release_authorized:true},
      {...advice,proposals:[]},
      {...advice,proposals:[{...advice.proposals[0],role:"legal"}]},
      {...advice,proposals:[{...advice.proposals[0],recommendation:"unverified"}]},
    ]) {
      assert.throws(()=>verifyTeamAdvice(rows,altered,window));
      assert.throws(()=>checkedTeamAdvice(rows,altered,window), /team_advice_qa_failed/);
    }
  }
  assert.equal(verifyTeamAdvice(null,buildTeamAdvice(null),"weekly").state,"no_data");
});

test("weekly and daily review agree on threshold boundaries and tied roles", async () => {
  const { verifyTeamAdvice } = await import("../../supabase/functions/_shared/fam-team-advisor-qa.mjs");
  const { buildDailyTeamAdvice } = await import("../../supabase/functions/_shared/fam-team-advisor.mjs");
  let seed=217;
  const next=()=>{ seed=(seed*1664525+1013904223)>>>0; return (seed >>> 16) % 16; };
  for (let i=0; i<128; i++) {
    const weekly=staff().map(row=>({...row,queue_completed_7d:next(),queue_failed_7d:next()}));
    const daily=weekly.map(row=>({role:row.role,completed_24h:row.queue_completed_7d,failed_or_blocked_24h:row.queue_failed_7d}));
    assert.equal(verifyTeamAdvice(weekly,buildTeamAdvice(weekly),"weekly").release_authorized,false);
    assert.equal(verifyTeamAdvice(daily,buildDailyTeamAdvice(daily),"daily").release_authorized,false);
  }
});
