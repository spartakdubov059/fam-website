import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareLegacyProfileStageBatch } from './synthetic-profile-stage-ydb.mjs';
const nowSeconds=1800000000;
const profile=(o={})=>({id:'12345678-1234-4234-8234-123456789abc',school_id:'source-school-1',role:'student',first_name:'Аня',last_name:'Ученик',class_name:'7А',city:null,avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required',...o});
const snapshot=(profileInput=profile(),authStatus={})=>({profile:profileInput,authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:nowSeconds,...authStatus}});
test('reviewed profile staging accepts ordinary UUIDs only with an explicit school catalog',()=>{
 assert.equal(prepareLegacyProfileStageBatch([snapshot()]).code,'INVALID_BATCH');
 const plan=prepareLegacyProfileStageBatch([snapshot()],{schoolIds:['source-school-1'],nowSeconds});
 assert.equal(plan.ok,true);assert.equal(plan.profiles[0].user_id,profile().id);assert.equal(plan.profiles[0].profile_version.length,64);
 assert.equal(plan.profiles[0].link_eligible,true);
 assert.equal(Object.hasOwn(plan.profiles[0],'issuer'),false);assert.equal(Object.hasOwn(plan.profiles[0],'subject'),false);
});
test('profile stage refuses unreviewed schools, duplicate IDs and unresolved avatars',()=>{
 assert.equal(prepareLegacyProfileStageBatch([snapshot()],{schoolIds:['different-school'],nowSeconds}).code,'INVALID_PROFILE_AUTHORITY');
 assert.equal(prepareLegacyProfileStageBatch([snapshot(),snapshot()],{schoolIds:['source-school-1'],nowSeconds}).code,'DUPLICATE_BATCH_UUID');
 assert.equal(prepareLegacyProfileStageBatch([snapshot(profile({avatar_url:'https://source.invalid/private/avatar'}))],{schoolIds:['source-school-1'],nowSeconds}).code,'AVATAR_RECONCILIATION_REQUIRED');
});
test('legacy staging requires a fresh exact auth-status snapshot and separates profile activity from link eligibility',()=>{
 const banned=prepareLegacyProfileStageBatch([snapshot(profile(),{bannedUntil:'2027-01-16T00:00:00Z'})],{schoolIds:['source-school-1'],nowSeconds});
 assert.equal(banned.ok,true);assert.equal(banned.profiles[0].active,true);assert.equal(banned.profiles[0].link_eligible,false);
 for(const change of [{checkedAt:nowSeconds-301},{checkedAt:nowSeconds+1},{unexpected:false}]){
  assert.notEqual(prepareLegacyProfileStageBatch([snapshot(profile(),change)],{schoolIds:['source-school-1'],nowSeconds}).ok,true);
 }
 const anonymous=prepareLegacyProfileStageBatch([snapshot(profile(),{isAnonymous:true})],{schoolIds:['source-school-1'],nowSeconds});
 assert.equal(anonymous.ok,true);assert.equal(anonymous.profiles[0].active,false);assert.equal(anonymous.profiles[0].link_eligible,false);
 assert.equal(prepareLegacyProfileStageBatch([profile()],{schoolIds:['source-school-1'],nowSeconds}).code,'INVALID_AUTH_STATUS_SNAPSHOT');
});
test('role-bearing profiles retain reviewed source fields but cannot be linked before authority review',()=>{
 for(const profileInput of [
  profile({role:'council_member'}),
  profile({role:'school_admin'}),
  profile({person_type:'school_staff',class_name:null,staff_position:'Director',staff_verification_status:'approved'}),
 ]){
  const result=prepareLegacyProfileStageBatch([snapshot(profileInput,{})],{schoolIds:['source-school-1'],nowSeconds});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.profiles[0].role,profileInput.role);
  assert.equal(result.profiles[0].person_type,profileInput.person_type);
  assert.equal(result.profiles[0].active,true);
  // Eligibility describes source auth status, not authority to link.
  assert.equal(result.profiles[0].link_eligible,true);
  const banned=prepareLegacyProfileStageBatch([snapshot(profileInput,{bannedUntil:'2027-01-16T00:00:00Z'})],{schoolIds:['source-school-1'],nowSeconds});
  assert.equal(banned.profiles[0].link_eligible,false);
  assert.equal(result.profiles[0].profile_version.length,64);
 }
 assert.equal(prepareLegacyProfileStageBatch([{...snapshot(profile()),authorityReviewRequired:true}],
  {schoolIds:['source-school-1'],nowSeconds}).code,'PROFILE_ROLE_AUTHORITY_REVIEW_REQUIRED');
});
