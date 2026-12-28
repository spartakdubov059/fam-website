import test from 'node:test';
import assert from 'node:assert/strict';
import { runSchoolJob } from '../run-school-job.mjs';
test('school jobs require explicit enablement, readiness and complete results', async () => {
  let closed = 0;
  const env = { FAM_RU_SCHOOL_JOBS_ENABLED:'1' };
  const runtimeFactory = async () => ({
    getBackgroundReadiness:async () => ({database:true,objectStorageConfigured:true,objectStorageReady:true}),
    recoverAccountDeletions:async () => ({claimed:2,completed:2,failed:0}),
    close:async () => { closed++; }
  });
  await assert.rejects(runSchoolJob('account_deletion_recovery',{env:{},runtimeFactory}));
  await assert.rejects(runSchoolJob('sh',{env,runtimeFactory}));
  assert.equal((await runSchoolJob('account_deletion_recovery',{env,runtimeFactory})).ok,true);
  await assert.rejects(runSchoolJob('account_deletion_recovery',{env,runtimeFactory:async()=>({
    getBackgroundReadiness:async()=>({database:true,objectStorageConfigured:false}), close:async()=>{closed++}
  })}));
  await assert.rejects(runSchoolJob('runtime_health',{env,runtimeFactory:async()=>({
    getBackgroundReadiness:async()=>({database:true,objectStorageConfigured:true,objectStorageReady:false}),
    close:async()=>{closed++}
  })}));
  assert.equal(closed,3);
});
