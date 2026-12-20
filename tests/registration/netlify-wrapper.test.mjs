import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGuardedHandler,config} from '../../netlify/functions/wave-auth.mjs';
const request=()=>new Request('https://example.test/wave-auth/settings');
test('preview, branch, missing context or disabled flag never reach upstream',async()=>{
 let calls=0; const f=()=>{calls++;return new Response('ok')};
 for (const env of [{CONTEXT:'deploy-preview',FAM_AUTH_PROXY_ENABLED:'true'},{CONTEXT:'branch-deploy',FAM_AUTH_PROXY_ENABLED:'true'},{FAM_AUTH_PROXY_ENABLED:'true'},{CONTEXT:'production'},{}]) {
  const res=await createGuardedHandler(env,f)(request());assert.equal(res.status,404);assert.match(res.headers.get('cache-control'),/no-store/);
 }
 assert.equal(calls,0); assert.equal(config.path,'/wave-auth/:operation');
});
test('only explicit production gate invokes handler',async()=>{
 let calls=0;const res=await createGuardedHandler({CONTEXT:'production',FAM_AUTH_PROXY_ENABLED:'true'},()=>{calls++;return new Response('ok')})(request());assert.equal(res.status,200);assert.equal(calls,1);
});
