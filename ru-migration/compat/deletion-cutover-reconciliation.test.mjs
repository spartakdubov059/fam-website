import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileDeletionCutover, deletionJobDigest } from './deletion-cutover-reconciliation.mjs';
test('unresolved deletion cannot reactivate a user or reuse a previous lease', () => {
  const job = {id:'123e4567-e89b-42d3-a456-426614174001',user_id:'123e4567-e89b-42d3-a456-426614174000',status:'processing'};
  const profiles = [{user_id:job.user_id,active:false}];
  const decisions = [{job_id:job.id,source_sha256:deletionJobDigest(job),action:'resume_with_new_lease'}];
  assert.equal(reconcileDeletionCutover({jobs:[job],profiles,decisions}).ok,true);
  assert.equal(reconcileDeletionCutover({jobs:[job],profiles:[{...profiles[0],active:true}],decisions}).ok,false);
  assert.equal(reconcileDeletionCutover({jobs:[{...job,status:'failed'}],profiles,decisions}).ok,false);
  assert.equal(reconcileDeletionCutover({jobs:[job],profiles,decisions:[]}).ok,false);
  assert.equal(reconcileDeletionCutover({jobs:[job],profiles,decisions}).live_cutover_authorized,false);
  assert.equal(reconcileDeletionCutover({jobs:[job,{...job,id:job.id.toUpperCase()}],profiles,decisions}).ok,false);
  assert.equal(reconcileDeletionCutover({jobs:[job],profiles:[{...profiles[0],user_id:job.user_id.toUpperCase()}],decisions}).ok,false);
});
