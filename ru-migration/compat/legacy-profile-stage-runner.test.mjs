import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {prepareLegacyProfileStageBatch,stageLegacyProfileExport} from './synthetic-profile-stage-ydb.mjs';

const nowSeconds=1800000000,school='reviewed-school-id';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function snapshots(count){
  return Array.from({length:count},(_,index)=>{
    const id=`90000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`;
    return {profile:{id,school_id:school,role:'student',first_name:'Synthetic',last_name:'Migration',class_name:'7А',
      city:null,avatar_url:'',person_type:'student',staff_position:null,staff_verification_status:'not_required'},
      authStatus:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:nowSeconds},authorityReviewRequired:false};
  });
}
function packageOf(stageSnapshots){return {ok:true,code:'LEGACY_PROFILES_EXPORTED',row_count:stageSnapshots.length,
  source_digest:digest(['source snapshot']),stage_manifest_sha256:digest(stageSnapshots),stage_snapshots:stageSnapshots,
  live_import_authorized:false};}

test('stages a full profile package in bounded chunks and resumes after an interrupted chunk',async()=>{
  const rows=new Map();let calls=0,failSecond=true;
  const repository={async stageBatch(batch){
    calls++;
    const plan=prepareLegacyProfileStageBatch(batch,{schoolIds:[school],nowSeconds});
    if(!plan.ok)return plan;
    if(calls===2&&failSecond){failSecond=false;return {ok:false,code:'STAGING_UNAVAILABLE'};}
    let inserted=0,unchanged=0;
    for(const profile of plan.profiles){if(rows.has(profile.user_id))unchanged++;else{rows.set(profile.user_id,profile);inserted++;}}
    return {ok:true,code:'LEGACY_PROFILE_BATCH_STAGED',inserted,unchanged};
  }};
  const exported=packageOf(snapshots(60));
  const interrupted=await stageLegacyProfileExport({exported,repository,schoolIds:[school],nowSeconds:()=>nowSeconds});
  assert.equal(interrupted.ok,false);assert.equal(interrupted.completed_chunks,1);assert.equal(interrupted.resume_supported,true);
  assert.equal(interrupted.reexport_if_auth_snapshot_stale,true);
  assert.equal(rows.size,25);
  const resumed=await stageLegacyProfileExport({exported,repository,schoolIds:[school],nowSeconds:()=>nowSeconds});
  assert.equal(resumed.code,'LEGACY_PROFILE_STAGE_DONE');assert.equal(resumed.inserted,35);assert.equal(resumed.unchanged,25);
  assert.equal(resumed.completed_chunks,3);assert.equal(rows.size,60);
  assert.ok([...rows.values()].every(profile=>profile.link_eligible===true));
});

test('preflights the whole package and rejects tampering or stale auth before any write',async()=>{
  let calls=0;const repository={async stageBatch(){calls++;return {ok:true,inserted:25,unchanged:0};}};
  const original=packageOf(snapshots(30));
  const tampered=structuredClone(original);tampered.stage_snapshots[0].profile.first_name='Changed';
  assert.equal((await stageLegacyProfileExport({exported:tampered,repository,schoolIds:[school],nowSeconds:()=>nowSeconds})).code,
    'INVALID_PROFILE_STAGE_PACKAGE');
  const stale=structuredClone(original);stale.stage_snapshots[29].authStatus.checkedAt=nowSeconds-301;
  stale.stage_manifest_sha256=digest(stale.stage_snapshots);
  assert.equal((await stageLegacyProfileExport({exported:stale,repository,schoolIds:[school],nowSeconds:()=>nowSeconds})).code,
    'INVALID_AUTH_STATUS_SNAPSHOT');
  assert.equal(calls,0);
});

test('rejects duplicate UUIDs across chunk boundaries before staging any rows',async()=>{
  let calls=0;const repository={async stageBatch(){calls++;return {ok:true,inserted:25,unchanged:0};}};
  const source=snapshots(26);source[25].profile.id=source[0].profile.id;
  assert.equal((await stageLegacyProfileExport({exported:packageOf(source),repository,schoolIds:[school],
    nowSeconds:()=>nowSeconds})).code,'DUPLICATE_PROFILE_STAGE_UUID');
  assert.equal(calls,0);
});
