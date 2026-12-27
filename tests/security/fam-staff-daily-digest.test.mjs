import test from 'node:test';
import assert from 'node:assert/strict';
import { formatStaffDailyDigest } from '../../supabase/functions/fam-agent-worker/staff-daily-digest.mjs';
const roles=['orchestrator','safety','legal','technical','quality','integrator','recruiter','moderation','growth'];
const rows=()=>roles.map(role=>({role,active:1,completed_24h:2,failed_or_blocked_24h:0,plans_24h:3}));
test('staff digest formats only complete bounded aggregate records',()=>{
  const summary=formatStaffDailyDigest(rows());
  assert.match(summary,/Босс 1\/2\/0\/3/);
  assert.match(summary,/Советник по развитию/);
  assert.match(summary,/не подтверждает исправление/);
  assert.equal(formatStaffDailyDigest(null),null);
  assert.equal(formatStaffDailyDigest(rows().slice(1)),null);
  const duplicate=rows(); duplicate[1].role=duplicate[0].role;
  assert.equal(formatStaffDailyDigest(duplicate),null);
  const extra=rows(); extra[0].private_text='synthetic';
  assert.equal(formatStaffDailyDigest(extra),null);
  const invalid=rows(); invalid[0].active=-1;
  assert.equal(formatStaffDailyDigest(invalid),null);
});
