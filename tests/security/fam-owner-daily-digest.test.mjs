import test from "node:test";
import assert from "node:assert/strict";
import {projectOwnerDailyDigest} from "../../supabase/functions/fam-owner-task-intake/daily-digest.mjs";
import {createOwnerChatAdapter} from "../../supabase/functions/fam-owner-task-intake/chat-adapter.mjs";

const now=Date.now();
const roles=["orchestrator","safety","legal","technical","quality","integrator","recruiter","moderation","growth"];
const digest={scope:"FAM_CURRENT",report_date:new Date(now).toISOString().slice(0,10),
  generated_at:new Date(now).toISOString(),release_authorized:false,
  roles:roles.map(role=>({role,active:1,completed_24h:2,failed_or_blocked_24h:0,plans_24h:1}))};
test("owner digest rejects stale, incomplete and unbounded data",()=>{
  assert.ok(projectOwnerDailyDigest(digest,now));
  for(const bad of [{...digest,scope:"FAM_RU"},{...digest,release_authorized:true},
    {...digest,generated_at:new Date(now-49*3600000).toISOString()},
    {...digest,generated_at:new Date(now+3600000).toISOString()},
    {...digest,roles:digest.roles.slice(1)},{...digest,raw:"private"},
    {...digest,roles:digest.roles.map(()=>digest.roles[0])},
    {...digest,roles:digest.roles.map(r=>({...r,active:-1}))},
    {...digest,roles:digest.roles.map(r=>({...r,description:"private"}))}]) {
    assert.equal(projectOwnerDailyDigest(bad,now),null);
  }
});
test("owner report uses only the authenticated RPC and fails closed",async()=>{
  const calls=[];
  const adapter=createOwnerChatAdapter({ownerRpc:async(name,args)=>{calls.push([name,args]);return digest;}});
  assert.equal((await adapter("get_daily_report",{})).ok,true);
  assert.deepEqual(calls,[["get_fam_owner_daily_digest",{}]]);
  assert.equal((await adapter("get_daily_report",{scope:"FAM_RU"})).ok,false);
  assert.equal(calls.length,1);
  const unavailable=createOwnerChatAdapter({ownerRpc:async()=>null});
  assert.equal((await unavailable("get_daily_report",{})).ok,false);
});

test("daily advice uses the validated 24-hour report and never authorizes changes", () => {
  const withFailures={...digest,roles:digest.roles.map(row=>row.role==="quality"
    ? {...row,completed_24h:9,failed_or_blocked_24h:3} : row)};
  const result=projectOwnerDailyDigest(withFailures,now);
  assert.equal(result.team_advisory.state,"confirmed");
  assert.equal(result.team_advisory.release_authorized,false);
  assert.deepEqual(result.team_advisory.proposals.map(({role,reason,completed_24h,failed_or_blocked_24h})=>
    ({role,reason,completed_24h,failed_or_blocked_24h})),[{
      role:"quality",reason:"review_repeated_failures_or_blocks",completed_24h:9,failed_or_blocked_24h:3
    }]);
  assert.equal(projectOwnerDailyDigest({...withFailures,scope:"FAM_RU"},now),null);
  const empty={...digest,roles:digest.roles.map(row=>({...row,completed_24h:0,failed_or_blocked_24h:0}))};
  assert.equal(projectOwnerDailyDigest(empty,now).team_advisory.state,"no_data");
});
test("daily technical memory is scoped to the report time and never authorizes release",()=>{
  const memory={version:1,role:"technical",state:"observed",window_days:30,
    observed_at:new Date(now).toISOString(),
    entries:[{task_key:"audit_accessibility",outcome:"qa_failed",task_count:2}]};
  const result=projectOwnerDailyDigest({...digest,technical_memory:memory},now);
  assert.deepEqual(result.technical_memory.review_task_keys,["audit_accessibility"]);
  assert.equal(result.technical_memory.release_authorized,false);
  assert.equal(projectOwnerDailyDigest({...digest,technical_memory:{...memory,observed_at:new Date(now-600000).toISOString()}},now),null);
  assert.equal(projectOwnerDailyDigest({...digest,technical_memory:{...memory,entries:[{...memory.entries[0],text:"private"}]}},now),null);
  assert.equal(projectOwnerDailyDigest({...digest,technical_memory:null},now).technical_memory,null);
});
