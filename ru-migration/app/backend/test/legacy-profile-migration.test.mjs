import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { legacyProfileStageDigest, mapLegacyProfileForMigration, mapLegacyProfileSnapshot, resolveLegacyAuthStatus } from '../services/legacy-profile-migration.mjs';
const fixture = ()=>({id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',school_id:'lyceum_3',role:'student',active:true,first_name:'Synthetic',last_name:'Pupil',class_name:'7А',city:null,avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required'});
const cases = [
  ["preserves original UUID and profile fields", ()=>{}, "PASS"],
  ["preserves inactive status", x=>x.active=false, "PASS"],
  ["preserves admin role without granting a new identity", x=>x.role='school_admin', "PASS"],
  ["preserves empty versus null values", x=>{x.city='';x.avatar_url='';}, "PASS"],
  ["rejects noncanonical UUID", x=>x.id=x.id.toUpperCase(), "INVALID_LEGACY_ID"],
  ["rejects unknown school", x=>x.school_id='unknown', "INVALID_PROFILE_AUTHORITY"],
  ["rejects unknown role", x=>x.role='superadmin', "INVALID_PROFILE_AUTHORITY"],
  ["rejects ambiguous activity", x=>x.active=null, "INVALID_PROFILE_AUTHORITY"],
  ["rejects unexpected fields", x=>x.email='synthetic@example.invalid', "INVALID_PROFILE_FIELDS"],
  ["rejects missing fields", x=>delete x.staff_position, "INVALID_PROFILE_FIELDS"],
  ["rejects excessive name instead of truncating", x=>x.first_name='a'.repeat(81), "INVALID_PROFILE_TEXT"],
  ["rejects control characters", x=>x.city='bad\nvalue', "INVALID_PROFILE_TEXT"],
  ["rejects malformed class", x=>x.class_name='12А', "INVALID_CLASS"],
  ["rejects unknown participant category", x=>x.person_type='other', "INVALID_PERSON_TYPE"],
  ["rejects class assigned to parent", x=>x.person_type='parent', "PERSON_TYPE_CLASS_CONFLICT"],
  ["preserves valid staff approval", x=>{x.person_type='school_staff';x.class_name=null;x.staff_position='Synthetic staff';x.staff_verification_status='approved';}, "PASS"],
  ["rejects staff missing verified-state provenance", x=>{x.person_type='school_staff';x.class_name=null;x.staff_position='Synthetic staff';}, "STAFF_REVIEW_REQUIRED"],
  ["rejects staff status on student", x=>x.staff_verification_status='approved', "STAFF_REVIEW_REQUIRED"],
  ["rejects nonempty legacy avatar instead of losing it", x=>x.avatar_url='https://synthetic.invalid/avatar', "AVATAR_RECONCILIATION_REQUIRED"],
  ["rejects fake Yandex binding in source", x=>x.subject='1234', "INVALID_PROFILE_FIELDS"]
];
for(const [name,mutate,want] of cases) test(name,()=>{const source=fixture();mutate(source);const result=mapLegacyProfileForMigration(source);if(want==='PASS'){const {id,...rest}=source;assert.deepEqual(result,{ok:true,profile:{user_id:id,...rest}});assert.equal(Object.hasOwn(result.profile,'issuer'),false);assert.equal(Object.hasOwn(result.profile,'subject'),false);}else assert.deepEqual(result,{ok:false,code:want});});

test('profile migration fields stay aligned with source and YDB schemas without staging login identity',()=>{
 const root=new URL('../../../../',import.meta.url);
 const source=readFileSync(new URL('supabase/migrations/20261116120000_fam_person_types_and_school_applicant_privacy.sql',root),'utf8');
 const sourceCore=readFileSync(new URL('index.html',root),'utf8');
 const staged=readFileSync(new URL('../../../compat/legacy-account-link-schema.yql',import.meta.url),'utf8');
 const target=readFileSync(new URL('../schema/02_user_profiles.yql',import.meta.url),'utf8')+
  readFileSync(new URL('../schema/24_person_types.yql',import.meta.url),'utf8');
 const input=fixture(),mapped=mapLegacyProfileForMigration(input);
 assert.equal(mapped.ok,true);
 assert.deepEqual(Object.keys(mapped.profile).sort(),['user_id','school_id','role','active','first_name','last_name','class_name','city','avatar_url','person_type','staff_position','staff_verification_status'].sort());
 for(const field of ['person_type','staff_position','staff_verification_status']){
  assert.match(source,new RegExp(`add column if not exists\\s+${field}\\b`,'i'));
  assert.match(target,new RegExp(`add column ${field}\\b`,'i'));
  assert.match(staged,new RegExp(`\\b${field}\\b`,'i'));
 }
 for(const field of ['id','school_id','role','first_name','last_name','class_name','city','avatar_url'])assert.match(sourceCore,new RegExp(`\\b${field}\\b`));
 assert.doesNotMatch(staged,/\\b(issuer|subject|email|password)\\b/i);
 assert.match(staged,/link_eligible Bool NOT NULL/);
 assert.equal(Object.hasOwn(mapped.profile,'issuer'),false);
 assert.equal(Object.hasOwn(mapped.profile,'subject'),false);
});

test('legacy profile digest binds the current auth-link eligibility bit',()=>{
 const {active,...sourceProfile}=fixture(),nowSeconds=1800000000;
 const auth={deletedAt:null,bannedUntil:'2027-01-16T00:00:00Z',isAnonymous:false,checkedAt:nowSeconds};
 const banned=mapLegacyProfileSnapshot(sourceProfile,auth,{nowSeconds,schoolIds:['lyceum_3']});
 const allowed=mapLegacyProfileSnapshot(sourceProfile,{...auth,bannedUntil:null},{nowSeconds,schoolIds:['lyceum_3']});
 assert.equal(banned.ok,true);assert.equal(allowed.ok,true);
 assert.notEqual(legacyProfileStageDigest(banned.profile,{linkEligible:banned.link_eligible}),
  legacyProfileStageDigest(allowed.profile,{linkEligible:allowed.link_eligible}));
 assert.throws(()=>legacyProfileStageDigest(banned.profile,{linkEligible:'true'}),/invalid link eligibility/);
});

test('profile mapper accepts only explicitly reviewed school catalog IDs when supplied',()=>{
 const input=fixture();input.school_id='school-catalog-entry-uuid';
 assert.deepEqual(mapLegacyProfileForMigration(input),{ok:false,code:'INVALID_PROFILE_AUTHORITY'});
 const result=mapLegacyProfileForMigration(input,{schoolIds:['school-catalog-entry-uuid']});
 assert.equal(result.ok,true);assert.equal(result.profile.school_id,'school-catalog-entry-uuid');
 assert.equal(Object.hasOwn(result.profile,'issuer'),false);
 assert.deepEqual(mapLegacyProfileForMigration(input,{schoolIds:[]}),{ok:false,code:'INVALID_PROFILE_AUTHORITY'});
});

test('auth metadata distinguishes durable profile activity from a temporary link ban',()=>{
 const nowSeconds=1800000000,auth={deletedAt:null,bannedUntil:'2027-01-16T00:00:00Z',isAnonymous:false,checkedAt:nowSeconds-30};
 assert.deepEqual(resolveLegacyAuthStatus(auth,{nowSeconds}),{ok:true,profileActive:true,linkEligible:false,live_import_authorized:false});
 auth.bannedUntil='2026-01-15T00:00:00Z';
 assert.equal(resolveLegacyAuthStatus(auth,{nowSeconds}).linkEligible,true);
 auth.deletedAt='2026-01-15T00:00:00Z';
 assert.deepEqual(resolveLegacyAuthStatus(auth,{nowSeconds}),{ok:true,profileActive:false,linkEligible:false,live_import_authorized:false});
 auth.deletedAt=null;auth.isAnonymous=true;
 assert.equal(resolveLegacyAuthStatus(auth,{nowSeconds}).profileActive,false);
});

test('auth status projection rejects stale, future, malformed, or unclassified auth snapshots',()=>{
 const nowSeconds=1800000000,auth={deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:nowSeconds};
 for(const change of [x=>x.checkedAt=nowSeconds-301,x=>x.checkedAt=nowSeconds+1,x=>x.bannedUntil='later',x=>x.email='pupil@example.invalid']){
  const row={...auth};change(row);assert.equal(resolveLegacyAuthStatus(row,{nowSeconds}).ok,false);
 }
});

test('normalized profile snapshot derives active only from fresh auth metadata',()=>{
 const input=fixture(),{active,...sourceProfile}=input,nowSeconds=1800000000;
 const auth={deletedAt:null,bannedUntil:'2027-01-16T00:00:00Z',isAnonymous:false,checkedAt:nowSeconds};
 const staged=mapLegacyProfileSnapshot(sourceProfile,auth,{nowSeconds,schoolIds:['lyceum_3']});
 assert.equal(staged.ok,true);assert.equal(staged.profile.active,true);assert.equal(staged.link_eligible,false);
 auth.deletedAt='2026-01-15T00:00:00Z';
 const deleted=mapLegacyProfileSnapshot(sourceProfile,auth,{nowSeconds,schoolIds:['lyceum_3']});
 assert.equal(deleted.ok,true);assert.equal(deleted.profile.active,false);assert.equal(deleted.link_eligible,false);
 assert.equal(mapLegacyProfileSnapshot(input,auth,{nowSeconds,schoolIds:['lyceum_3']}).code,'INVALID_PROFILE_SNAPSHOT');
});
