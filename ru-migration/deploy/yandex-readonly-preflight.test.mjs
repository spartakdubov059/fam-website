import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectYandexAccount} from './yandex-readonly-preflight.mjs';
const token='synthetic-token-'.repeat(4);
const run=async (_cli,args)=>({stdout:args[0]==='iam'?token:JSON.stringify([{id:'private-cloud-id'}])});
test('read-only inspection follows pages and exposes only counts and statuses',async()=>{
  let calls=0;
  const result=await inspectYandexAccount({run,fetchImpl:async(url,options)=>{
    assert.equal(url.origin,'https://billing.api.cloud.yandex.net');
    assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,'Bearer '+token);
    return {ok:true,json:async()=>++calls===1?{billingAccounts:[{id:'secret-id',status:'PAY_OR_BIND',active:true}],nextPageToken:'next'}:
      {billingAccounts:[]}};
  }});
  assert.equal(calls,2);assert.equal(result.accessible_clouds,1);
  assert.deepEqual(result.billing_accounts,[{status:'PAY_OR_BIND',active:true}]);
  assert.equal(result.cloud_deployment_authorized,false);
  assert.doesNotMatch(JSON.stringify(result),/secret-id|private-cloud-id|synthetic-token/);
});
test('errors, repeated cursors and invalid tokens fail closed without leaking errors',async()=>{
  for(const options of [
    {run:async()=>{throw Error(token);}},
    {run:async()=>({stdout:'short'})},
    {run,fetchImpl:async()=>({ok:false})},
    {run,fetchImpl:async()=>({ok:true,json:async()=>({billingAccounts:[],nextPageToken:'same'})})},
  ]){
    const result=await inspectYandexAccount(options);
    assert.equal(result.ok,false);assert.equal(result.resources_created,false);
    assert.doesNotMatch(JSON.stringify(result),/synthetic-token/);
  }
});

test('an empty protobuf response means no accessible billing accounts',async()=>{
  const result=await inspectYandexAccount({run,fetchImpl:async()=>({ok:true,json:async()=>({})})});
  assert.equal(result.ok,true);assert.equal(result.accessible_billing_accounts,0);
  assert.equal(result.cloud_deployment_authorized,false);
});
