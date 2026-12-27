import test from 'node:test';
import assert from 'node:assert/strict';
import { legacyProfileStageDigest, mapLegacyProfileForMigration } from '../app/backend/services/legacy-profile-migration.mjs';
import { createYdbLegacyAccountLinkRepository } from './legacy-account-link-ydb.mjs';

const userId='12345678-1234-4234-8234-123456789abc',challengeId='a'.repeat(64),issuer='https://login.yandex.ru',subject='990000000001';
const profile=overrides=>({user_id:userId,school_id:'source-school-1',role:'school_admin',active:true,first_name:'Synthetic',last_name:'Migration',
  class_name:'7А',city:null,avatar_url:null,person_type:'student',staff_position:null,staff_verification_status:'not_required',...overrides});

test('legacy linking refuses an unsealed school before consuming proof or creating a profile', async () => {
  const staged = profile({ role: 'student' });
  const mapped = mapLegacyProfileForMigration({ id: userId, school_id: staged.school_id, role: staged.role, active: true,
    first_name: staged.first_name, last_name: staged.last_name, class_name: staged.class_name, city: null, avatar_url: null,
    person_type: 'student', staff_position: null, staff_verification_status: 'not_required' }, { schoolIds: [staged.school_id] });
  assert.equal(mapped.ok, true);
  const version = legacyProfileStageDigest(mapped.profile, { linkEligible: true });
  const calls = [];
  const sql = () => { throw Error('transaction required'); };
  sql.begin = async callback => callback(async strings => {
    const text = strings.join(' '); calls.push(text);
    if (text.includes('FROM fam_legacy_migration_challenges')) return [[{ user_id: userId }]];
    if (text.includes('FROM fam_legacy_migration_profiles')) return [[{ ...staged, profile_version: version, ready: true, link_eligible: true }]];
    if (text.includes('FROM fam_school_bootstrap_seals')) return [[]];
    throw Error('unexpected query after missing seal');
  });
  assert.deepEqual(await createYdbLegacyAccountLinkRepository(sql).linkVerifiedAccount({
    challengeId, legacyUserId: userId, profileVersion: version, issuer, subject,
  }), { ok: false, code: 'LINK_UNAVAILABLE' });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(text => !/INSERT|UPDATE/.test(text)));
});

test('legacy link refuses source admin roles before writing identities or consuming proof',async()=>{
  const staged=profile();
  const mapped=mapLegacyProfileForMigration({id:userId,school_id:staged.school_id,role:staged.role,active:staged.active,
    first_name:staged.first_name,last_name:staged.last_name,class_name:staged.class_name,city:staged.city,avatar_url:staged.avatar_url,
    person_type:staged.person_type,staff_position:staged.staff_position,staff_verification_status:staged.staff_verification_status},
    {schoolIds:[staged.school_id]});
  assert.equal(mapped.ok,true);
  const version=legacyProfileStageDigest(mapped.profile,{linkEligible:true}),calls=[];
  const sql=()=>{throw new Error('transaction must be used');};
  sql.begin=async callback=>callback(async(strings,...values)=>{
    const text=strings.join(' ');calls.push(text);
    if(text.includes('FROM fam_legacy_migration_challenges'))return [[{user_id:userId}]];
    if(text.includes('FROM fam_legacy_migration_profiles'))return [[{...staged,profile_version:version,ready:true,link_eligible:true}]];
    throw new Error('admin role must stop before any later query');
  });
  const result=await createYdbLegacyAccountLinkRepository(sql).linkVerifiedAccount({
    challengeId,legacyUserId:userId,profileVersion:version,issuer,subject,
  });
  assert.deepEqual(result,{ok:false,code:'LINK_UNAVAILABLE'});
  assert.equal(calls.length,2);
  assert.ok(calls.every(text=>!text.includes('INSERT INTO fam_user_profiles')
    &&!text.includes('INSERT INTO fam_legacy_migration_links')&&!text.includes('UPDATE fam_legacy_migration_challenges')));
});

test('legacy link refuses staff categories and unreviewed staff status before writes',async()=>{
  for(const staged of [
    profile({role:'student',person_type:'school_staff',class_name:null,staff_position:'Director',staff_verification_status:'approved'}),
    profile({role:'council_member',staff_verification_status:'not_required'}),
  ]){
    const mapped=mapLegacyProfileForMigration({id:userId,school_id:staged.school_id,role:staged.role,active:staged.active,
      first_name:staged.first_name,last_name:staged.last_name,class_name:staged.class_name,city:staged.city,avatar_url:staged.avatar_url,
      person_type:staged.person_type,staff_position:staged.staff_position,staff_verification_status:staged.staff_verification_status},
      {schoolIds:[staged.school_id]});
    assert.equal(mapped.ok,true);
    const version=legacyProfileStageDigest(mapped.profile,{linkEligible:true}),calls=[];
    const sql=()=>{throw new Error('transaction must be used');};
    sql.begin=async callback=>callback(async(strings)=>{
      const text=strings.join(' ');calls.push(text);
      if(text.includes('FROM fam_legacy_migration_challenges'))return [[{user_id:userId}]];
      if(text.includes('FROM fam_legacy_migration_profiles'))return [[{...staged,profile_version:version,ready:true,link_eligible:true}]];
      throw new Error('unapproved role must stop before writes');
    });
    assert.deepEqual(await createYdbLegacyAccountLinkRepository(sql).linkVerifiedAccount({
      challengeId,legacyUserId:userId,profileVersion:version,issuer,subject,
    }),{ok:false,code:'LINK_UNAVAILABLE'});
    assert.equal(calls.length,2);
  }
});

test('legacy linking rejects a seal whose school is missing from the catalog', async () => {
  const staged = profile({ role: 'student' });
  const mapped = mapLegacyProfileForMigration({ id: userId, school_id: staged.school_id, role: staged.role, active: true,
    first_name: staged.first_name, last_name: staged.last_name, class_name: staged.class_name, city: null, avatar_url: null,
    person_type: 'student', staff_position: null, staff_verification_status: 'not_required' }, { schoolIds: [staged.school_id] });
  const version = legacyProfileStageDigest(mapped.profile, { linkEligible: true }), calls = [];
  const sql = () => { throw Error('transaction required'); };
  sql.begin = async callback => callback(async strings => {
    const text = strings.join(' '); calls.push(text);
    if (text.includes('FROM fam_legacy_migration_challenges')) return [[{ user_id: userId }]];
    if (text.includes('FROM fam_legacy_migration_profiles')) return [[{ ...staged, profile_version: version, link_eligible: true }]];
    if (text.includes('FROM fam_school_bootstrap_seals')) return [[{ school_id: staged.school_id }]];
    if (text.includes('FROM fam_schools')) return [[]];
    throw Error('no further queries permitted');
  });
  assert.deepEqual(await createYdbLegacyAccountLinkRepository(sql).linkVerifiedAccount({
    challengeId, legacyUserId: userId, profileVersion: version, issuer, subject,
  }), { ok: false, code: 'LINK_UNAVAILABLE' });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(text => !/INSERT|UPDATE/.test(text)));
});
