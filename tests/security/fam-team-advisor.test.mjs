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
