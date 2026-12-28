import test from 'node:test';
import assert from 'node:assert/strict';
import { assessPrivateBucket, auditPrivateBucket } from './audit-private-bucket.mjs';

const acl={Owner:{ID:'owner'},Grants:[{Permission:'FULL_CONTROL',Grantee:{Type:'CanonicalUser',ID:'owner'}}]};
test('bucket audit rejects public ACLs, grants and unreadable policy',async()=>{
  assert.equal(assessPrivateBucket(acl,null).ok,true);
  assert.equal(assessPrivateBucket(acl,JSON.stringify({Statement:[{Effect:'Deny'}]})).ok,true);
  assert.equal(assessPrivateBucket({...acl,Grants:[...acl.Grants,{Permission:'READ',Grantee:{Type:'Group',URI:'AllUsers'}}]},null).ok,false);
  assert.equal(assessPrivateBucket(acl,JSON.stringify({Statement:[{Effect:'Allow',Principal:'*'}]})).ok,false);
  assert.equal(assessPrivateBucket(acl,'invalid').ok,false);
  const calls=[];
  const result=await auditPrivateBucket(async command=>{
    calls.push(command.constructor.name);
    if(command.constructor.name==='GetBucketAclCommand') return acl;
    throw Object.assign(Error(),{name:'NoSuchBucketPolicy'});
  },'synthetic');
  assert.equal(result.ok,true);
  assert.deepEqual(calls,['GetBucketAclCommand','GetBucketPolicyCommand']);
  assert.equal((await auditPrivateBucket(async()=>{throw Error();},'synthetic')).ok,false);
  assert.equal((await auditPrivateBucket(async command=>{
    if(command.constructor.name==='GetBucketAclCommand') return acl;
    throw Error('denied');
  },'synthetic')).code,'BUCKET_POLICY_READ_FAILED');
});
