import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createSyntheticRestrictedArchive} from './synthetic-restricted-archive.mjs';
import {reviewSchoolAccountDisposition} from './school-accounts-disposition.mjs';
import {exportLegacyProfiles,deferredAvatarSourceDigest} from './legacy-profile-source-export.mjs';

const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',reviewer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const sourceSha256='a'.repeat(64);
function fixture(){
  const objects=new Map();
  const store={async putIfAbsent(key,bytes){if(!objects.has(key))objects.set(key,Buffer.from(bytes));},
    async get(key){return objects.get(key);}};
  const key=randomBytes(32);
  const authorizeReview=async input=>input.reviewedBy===reviewer&&input.sourceId===id;
  return {objects,store,key,authorizeReview,archive:createSyntheticRestrictedArchive({store,key,authorizeReview,environment:'synthetic'})};
}

test('encrypted archive is immutable across retries and binds source, reviewer and payload',async()=>{
  const f=fixture(),identity={sourceTable:'public.school_accounts',sourceId:id,sourceSha256,reviewedBy:reviewer};
  const payload=Buffer.from('synthetic private record');
  const first=await f.archive.archive({...identity,payload}),second=await f.archive.archive({...identity,payload});
  assert.equal(first.ok,true);assert.equal(second.receipt,first.receipt);assert.equal(f.objects.size,1);
  const bytes=[...f.objects.values()][0];
  assert.equal(bytes.includes(payload),false);
  assert.equal(await f.archive.verify({...identity,receipt:first.receipt}),true);
  assert.deepEqual((await f.archive.restore({...identity,receipt:first.receipt})).bytes,payload);
  assert.equal((await f.archive.restore({...identity,reviewedBy:id,receipt:first.receipt})).ok,false);
  assert.equal(await f.archive.verify({...identity,sourceSha256:'c'.repeat(64),receipt:first.receipt}),false);
  assert.equal(await f.archive.verify({...identity,reviewedBy:id,receipt:first.receipt}),false);
  assert.equal((await f.archive.archive({...identity,reviewedBy:id,payload})).ok,false);
  const wrongKey=createSyntheticRestrictedArchive({...f,key:randomBytes(32),environment:'synthetic'});
  assert.equal(await wrongKey.verify({...identity,receipt:first.receipt}),false);
  assert.equal((await wrongKey.restore({...identity,receipt:first.receipt})).ok,false);
  bytes[bytes.length-1]^=1;
  assert.equal(await f.archive.verify({...identity,receipt:first.receipt}),false);
  assert.equal((await f.archive.archive({...identity,payload})).code,'SYNTHETIC_ARCHIVE_READBACK_FAILED');
});

test('school-account disposition verifies actual encrypted archive readback',async()=>{
  const {archive}=fixture(),identity={sourceTable:'public.school_accounts',sourceId:id,sourceSha256,reviewedBy:reviewer};
  const stored=await archive.archive({...identity,payload:Buffer.from('synthetic school account')});
  const rows=[{id,source_sha256:sourceSha256}];
  const {createHash}=await import('node:crypto');
  const snapshot_digest=createHash('sha256').update(JSON.stringify(['fam-ru-school-accounts-v1',rows])).digest('hex');
  const config={snapshotReader:{async readSnapshot(){return {ok:true,rows,snapshot_digest};}},
    decisions:[{source_id:id,source_sha256:sourceSha256,reviewed_by:reviewer,
      disposition:'restricted_archive',archive_receipt:stored.receipt}],
    verifyArchiveReceipt:input=>archive.verify({sourceTable:'public.school_accounts',...input})};
  assert.equal((await reviewSchoolAccountDisposition(config)).ok,true);
  assert.equal((await reviewSchoolAccountDisposition({...config,decisions:[{...config.decisions[0],reviewed_by:id}]})).ok,false);
});

test('deferred avatar decision can verify a separately archived synthetic payload',async()=>{
  const {archive}=fixture();
  const row={id,school_id:'synthetic-school',role:'school_admin',first_name:'Synthetic',last_name:'Example',
    class_name:null,city:null,avatar_url:'https://synthetic.invalid/avatar',person_type:'school_staff',
    staff_position:'Synthetic staff',staff_verification_status:'approved',auth_id:id,
    deleted_at:'2026-09-01T00:00:00.000000Z',banned_until:null,is_anonymous:false};
  const sourceSha256=deferredAvatarSourceDigest(row);
  const stored=await archive.archive({sourceTable:'public.profiles',sourceId:id,sourceSha256,reviewedBy:reviewer,
    payload:Buffer.from('synthetic avatar bytes')});
  const {createHash}=await import('node:crypto');
  const snapshotDigest=createHash('sha256').update(JSON.stringify(['fam-ru-legacy-profile-source-v1',[row]])).digest('hex');
  const result=await exportLegacyProfiles({snapshotReader:{async readSnapshot(){return {ok:true,rows:[row],snapshotDigest};}},
    schoolIds:['synthetic-school'],nowSeconds:()=>1800000000,
    deferredAvatarDecisions:[{user_id:id,source_sha256:sourceSha256,reviewed_by:reviewer,
      disposition:'restricted_archive',reason_code:'preserve_for_review',archive_receipt:stored.receipt}],
    verifyDeferredAvatarDecision:d=>archive.verify({sourceTable:'public.profiles',sourceId:d.user_id,
      sourceSha256:d.source_sha256,reviewedBy:d.reviewed_by,receipt:d.archive_receipt})});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.avatar_deferred_count,1);
  assert.equal(JSON.stringify(result).includes(row.avatar_url),false);
});
