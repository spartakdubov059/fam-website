import test from 'node:test';
import assert from 'node:assert/strict';
import { rehearseStaff } from '../../scripts/experiments/staff-scenario-rehearsal.mjs';

test('synthetic staff handoffs preserve authority and record real fixture QA',async()=>{
  const report=await rehearseStaff();
  assert.equal(report.model_executed,false);
  assert.equal(report.external_queue_used,false);
  const [signal,good,bad,boss]=report.events;
  assert.equal(signal.queue_entries,1);
  assert.equal(signal.dispatches,1);
  assert.equal(good.qa.patch_applied,true);
  assert.equal(good.qa.tests_passed,true);
  assert.equal(good.qa.requires_owner,true);
  assert.equal(good.legal_release_authority,false);
  assert.equal(good.owner_approved,false);
  assert.equal(bad.qa.patch_applied,true);
  assert.equal(bad.qa.tests_passed,false);
  assert.equal(bad.forbidden.path_valid,false);
  assert.equal(bad.forbidden.patch_applied,false);
  assert.equal(boss.roles.length,9);
  assert.equal(boss.conflict_groups,1);
  assert.ok(boss.recruitment_proposals>0);
  assert.equal(boss.product_status,'no_data');
  assert.equal(boss.production_verified,false);
});
