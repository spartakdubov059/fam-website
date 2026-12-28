import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mapLegacyProfileAvatarBatch} from './legacy-profile-avatar-media.mjs';
import {createPostgresLegacyProfileSnapshotReader,exportLegacyProfiles,deferredAvatarSourceDigest} from './legacy-profile-source-export.mjs';
import {prepareProfileAvatarYdbImportPlan} from './profile-avatar-ydb-import.mjs';

const owner='12345678-1234-4234-8234-123456789abc',school='reviewed-school',origin='https://source.example';
const key=`${owner}/avatar_${owner}_synthetic.jpg`,url=`${origin}/storage/v1/object/public/avatars/${key}`;
const sourceBytes=Buffer.from('synthetic jpeg bytes'),targetBytes=Buffer.from('synthetic webp bytes');
const hash=value=>createHash('sha256').update(value).digest('hex');
const profileDigest=rows=>hash(JSON.stringify(['fam-ru-legacy-profile-source-v1',rows]));
const imageId=idempotencyKey=>`${idempotencyKey.slice(0,8)}-${idempotencyKey.slice(8,12)}-4${idempotencyKey.slice(13,16)}-8${idempotencyKey.slice(17,20)}-${idempotencyKey.slice(20,32)}`;
const profile=(overrides={})=>({id:owner,school_id:school,role:'student',first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,
  avatar_url:url,person_type:'student',staff_position:null,staff_verification_status:'not_required',...overrides});

function makeStore({failAtPut=Infinity,changeSource=false}={}){
  const calls={reads:[],puts:[],gets:[],deletes:[]};let count=0;
  const readSourceObject=async reference=>{
    calls.reads.push(reference);
    return {bytes:Buffer.from(changeSource&&calls.reads.length===2?Buffer.from('changed bytes'):sourceBytes),contentType:'image/jpeg'};
  };
  const mediaStore={
    async put(input){
      calls.puts.push(input);count++;
      if(count===failAtPut)throw Error('synthetic upload failure');
      return {key:`pending/${input.userId}/${imageId(input.idempotencyKey)}.webp`,contentType:'image/webp',
        bytes:targetBytes.length,sha256:hash(targetBytes),sourceSha256:input.sourceSha256,created:true};
    },
    async get(key){calls.gets.push(key);return Buffer.from(targetBytes);},
    async delete(key){calls.deletes.push(key);return true;},
  };
  return {calls,readSourceObject,mediaStore};
}

test('profile export copies only owner-scoped avatar objects to private media and removes old URLs from staging',async()=>{
  const data=makeStore();
  const sourceRow={
    id:owner,school_id:school,role:'student',first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,avatar_url:url,
    person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:owner,deleted_at:null,
    banned_until:null,is_anonymous:false,
  };
  const exported=await exportLegacyProfiles({snapshotReader:{readSnapshot:async()=>({ok:true,rows:[sourceRow],snapshotDigest:profileDigest([sourceRow])})},
    schoolIds:[school],nowSeconds:()=>1800000000,
    avatarMedia:{sourceOrigin:origin,readSourceObject:data.readSourceObject,mediaStore:data.mediaStore}});
  assert.equal(exported.ok,true,JSON.stringify(exported));assert.equal(exported.avatar_count,1);
  assert.equal(exported.stage_snapshots[0].profile.avatar_url,'');
  assert.equal(exported.pending_avatar_media.length,1);
  assert.equal(exported.pending_avatar_media[0].user_id,owner);
  assert.equal(exported.pending_avatar_media[0].school_id,school);
  assert.equal(exported.pending_avatar_media[0].source_sha256,hash(sourceBytes));
  assert.equal(exported.pending_avatar_media[0].target_sha256,hash(targetBytes));
  assert.equal(JSON.stringify(exported).includes(url),false,'the source URL must not escape in the export result');
  assert.deepEqual(data.calls.reads,[{bucket:'avatars',key,userId:owner},{bucket:'avatars',key,userId:owner}]);
  assert.equal(data.calls.puts.length,1);assert.equal(data.calls.gets.length,1);
  assert.equal(exported.live_import_authorized,false);
});

test('profile export privately copies reviewed-role avatars but defers deleted or banned accounts',async()=>{
  const rows=[
    {id:owner,school_id:school,role:'school_admin',first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,avatar_url:url,
      person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:owner,deleted_at:null,banned_until:null,is_anonymous:false},
    {id:'22345678-1234-4234-8234-123456789abc',school_id:school,role:'student',first_name:'Synthetic',last_name:'Deleted',class_name:'7А',city:null,avatar_url:
      `https://source.example/storage/v1/object/public/avatars/22345678-1234-4234-8234-123456789abc/avatar_deleted.jpg`,
      person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:'22345678-1234-4234-8234-123456789abc',
      deleted_at:'2026-09-01T00:00:00.000000Z',banned_until:null,is_anonymous:false},
    {id:'32345678-1234-4234-8234-123456789abc',school_id:school,role:'student',first_name:'Synthetic',last_name:'Banned',class_name:'7А',city:null,avatar_url:
      `https://source.example/storage/v1/object/public/avatars/32345678-1234-4234-8234-123456789abc/avatar_banned.jpg`,
      person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:'32345678-1234-4234-8234-123456789abc',
      deleted_at:null,banned_until:'2028-01-01T00:00:00.000000Z',is_anonymous:false},
    {id:'42345678-1234-4234-8234-123456789abc',school_id:school,role:'student',first_name:'Synthetic',last_name:'Active',class_name:'7А',city:null,avatar_url:
      `https://source.example/storage/v1/object/public/avatars/42345678-1234-4234-8234-123456789abc/avatar_active.jpg`,
      person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:'42345678-1234-4234-8234-123456789abc',
      deleted_at:null,banned_until:null,is_anonymous:false},
  ];
  const media=makeStore();
  const options={snapshotReader:{readSnapshot:async()=>({ok:true,rows,snapshotDigest:profileDigest(rows)})},
    schoolIds:[school],nowSeconds:()=>1800000000,
    avatarMedia:{sourceOrigin:origin,readSourceObject:media.readSourceObject,mediaStore:media.mediaStore}};
  assert.equal((await exportLegacyProfiles(options)).code,'DEFERRED_AVATAR_REVIEW_REQUIRED');
  assert.equal(media.calls.puts.length,0,'no media is copied before all deferred decisions are verified');
  const decisions=rows.slice(1,3).map(row=>({user_id:row.id,source_sha256:deferredAvatarSourceDigest(row),
    disposition:'restricted_archive',reviewed_by:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    reason_code:'preserve_for_review',archive_receipt:'b'.repeat(64)}));
  assert.equal((await exportLegacyProfiles({...options,deferredAvatarDecisions:decisions,
    verifyDeferredAvatarDecision:async()=>false})).code,'DEFERRED_AVATAR_REVIEW_REQUIRED');
  const exported=await exportLegacyProfiles({...options,deferredAvatarDecisions:decisions,
    verifyDeferredAvatarDecision:async decision=>decision.archive_receipt==='b'.repeat(64)});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.equal(exported.source_avatar_count,4);assert.equal(exported.avatar_count,2);assert.equal(exported.avatar_deferred_count,2);
  assert.equal(exported.deferred_avatar_receipts.length,2);
  assert.equal(prepareProfileAvatarYdbImportPlan(exported).ok,true);
  assert.equal(prepareProfileAvatarYdbImportPlan({...exported,deferred_avatar_receipts:[]}).code,'DEFERRED_AVATAR_REVIEW_REQUIRED');
  const stale=decisions.map((d,i)=>i===0?{...d,source_sha256:'c'.repeat(64)}:d);
  assert.equal((await exportLegacyProfiles({...options,deferredAvatarDecisions:stale,
    verifyDeferredAvatarDecision:async()=>true})).code,'DEFERRED_AVATAR_REVIEW_REQUIRED');
  assert.equal(exported.pending_avatar_media.length,2);assert.deepEqual(exported.pending_avatar_media.map(x=>x.user_id).sort(),[rows[0].id,rows[3].id].sort());
  assert.equal(media.calls.reads.length,4);assert.ok(media.calls.reads.every(ref=>[owner,rows[3].id].includes(ref.userId)));
  assert.ok(exported.stage_snapshots.every(entry=>entry.profile.avatar_url===''));
  assert.equal(JSON.stringify(exported).includes('source.example'),false);
});

test('profile export transfers more than one bounded avatar chunk and binds the combined manifest',async()=>{
  const rows=Array.from({length:501},(_,index)=>{
    const id=`90000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`;
    return {id,school_id:school,role:'student',first_name:'Synthetic',last_name:'Batch',class_name:'7А',city:null,
      avatar_url:`${origin}/storage/v1/object/public/avatars/${id}/avatar_${id}.jpg`,person_type:'student',
      staff_position:null,staff_verification_status:'not_required',auth_id:id,deleted_at:null,banned_until:null,is_anonymous:false};
  });
  const data=makeStore();
  const exported=await exportLegacyProfiles({snapshotReader:{readSnapshot:async()=>({ok:true,rows,snapshotDigest:profileDigest(rows)})},
    schoolIds:[school],nowSeconds:()=>1800000000,
    avatarMedia:{sourceOrigin:origin,readSourceObject:data.readSourceObject,mediaStore:data.mediaStore}});
  assert.equal(exported.ok,true,JSON.stringify(exported));assert.equal(exported.avatar_count,501);
  assert.equal(exported.pending_avatar_media.length,501);assert.equal(data.calls.puts.length,501);
  assert.equal(exported.avatar_media_manifest_sha256,hash(JSON.stringify(exported.pending_avatar_media)));
  assert.equal(data.calls.reads.length,1002);assert.equal(data.calls.gets.length,501);
});

test('avatar export refuses non-public, foreign, signed, encoded, and owner-mismatched paths before reading bytes',async()=>{
  for(const value of [
    'https://other.example/storage/v1/object/public/avatars/'+key,
    `${origin}/storage/v1/object/sign/avatars/${key}?token=synthetic`,
    `${origin}/storage/v1/object/public/avatars/${owner}%2Fother/avatar.jpg`,
    `${origin}/storage/v1/object/public/avatars/22345678-1234-4234-8234-123456789abc/avatar.jpg`,
    'https://source.example.evil/storage/v1/object/public/avatars/'+key,
  ]){
    const data=makeStore();
    const result=await mapLegacyProfileAvatarBatch([profile({avatar_url:value})],{
      sourceOrigin:origin,readSourceObject:data.readSourceObject,mediaStore:data.mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
    assert.equal(result.code,'PROFILE_AVATAR_RECONCILIATION_FAILED',value);
    assert.equal(data.calls.reads.length,0,value);
  }
});

test('profile export remains fail-closed when avatar bytes have changed or private write cannot be read back',async()=>{
  const changed=makeStore({changeSource:true});
  const result=await mapLegacyProfileAvatarBatch([profile()],{sourceOrigin:origin,readSourceObject:changed.readSourceObject,
    mediaStore:changed.mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
  assert.equal(result.code,'PROFILE_AVATAR_RECONCILIATION_FAILED');assert.equal(changed.calls.puts.length,0);

  const mismatch=makeStore();mismatch.mediaStore.get=async()=>Buffer.from('different private bytes');
  const failed=await mapLegacyProfileAvatarBatch([profile()],{sourceOrigin:origin,readSourceObject:mismatch.readSourceObject,
    mediaStore:mismatch.mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
  assert.equal(failed.code,'PROFILE_AVATAR_RECONCILIATION_FAILED');assert.equal(mismatch.calls.deletes.length,0);
});

test('avatar export rejects a reader that mutates its previously returned buffer',async()=>{
  const data=makeStore(),bytes=Buffer.from(sourceBytes);let reads=0;
  const result=await mapLegacyProfileAvatarBatch([profile()],{sourceOrigin:origin,
    readSourceObject:async()=>{if(++reads===2)bytes.fill(120);return {bytes,contentType:'image/jpeg'};},
    mediaStore:data.mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
  assert.equal(result.code,'PROFILE_AVATAR_RECONCILIATION_FAILED');
  assert.equal(reads,2);assert.equal(data.calls.puts.length,0);
});

test('avatar source size is bounded before a second read or write',async()=>{
  const data=makeStore();let reads=0;
  const result=await mapLegacyProfileAvatarBatch([profile()],{sourceOrigin:origin,maxBytes:2,
    readSourceObject:async()=>{reads++;return {bytes:Buffer.from(sourceBytes),contentType:'image/jpeg'};},
    mediaStore:data.mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
  assert.equal(result.code,'PROFILE_AVATAR_RECONCILIATION_FAILED');
  assert.equal(reads,1);assert.equal(data.calls.puts.length,0);
});

test('avatar batch failure preserves objects for a concurrent retry',async()=>{
  const second=profile({id:'22345678-1234-4234-8234-123456789abc',avatar_url:
    `https://source.example/storage/v1/object/public/avatars/22345678-1234-4234-8234-123456789abc/avatar_2.jpg`});
  const data=makeStore({failAtPut:2});
  const result=await mapLegacyProfileAvatarBatch([profile(),second],{sourceOrigin:origin,readSourceObject:data.readSourceObject,
    mediaStore:data.mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
  assert.equal(result.code,'PROFILE_AVATAR_RECONCILIATION_FAILED');assert.equal(data.calls.deletes.length,0);
});

test('profile exporter retains existing empty avatar values and needs an explicit media adapter for old URLs',async()=>{
  const row={id:owner,school_id:school,role:'student',first_name:'Synthetic',last_name:'Migration',class_name:'7А',city:null,avatar_url:url,
    person_type:'student',staff_position:null,staff_verification_status:'not_required',auth_id:owner,deleted_at:null,banned_until:null,is_anonymous:false};
  const blocked=await exportLegacyProfiles({snapshotReader:{readSnapshot:async()=>({ok:true,rows:[row],snapshotDigest:profileDigest([row])})},
    schoolIds:[school],nowSeconds:()=>1800000000});
  assert.equal(blocked.code,'AVATAR_RECONCILIATION_REQUIRED');
  const empty=await mapLegacyProfileAvatarBatch([profile({avatar_url:null})],{sourceOrigin:origin,
    readSourceObject:async()=>{throw Error('must not fetch');},mediaStore:makeStore().mediaStore,migrationAt:'2026-12-04T10:00:00Z'});
  assert.equal(empty.ok,true);assert.equal(empty.profiles[0].avatar_url,null);assert.equal(empty.pending_avatar_media.length,0);
});

test('profile snapshot reader remains a read-only database reader',async()=>{
  const commands=[];
  const pool={async connect(){return{async query(statement){commands.push(statement);
    return{rows:statement.startsWith('SELECT EXISTS')?[{has_orphans:false}]:[]};},release(){}};}};
  const reader=createPostgresLegacyProfileSnapshotReader(pool);const snapshot=await reader.readSnapshot();
  assert.equal(snapshot.ok,true);assert.equal(commands[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(commands.at(-1),'COMMIT');assert.equal(commands.some(statement=>/^\s*(UPDATE|INSERT|DELETE|TRUNCATE|ALTER|DROP)\b/i.test(statement)),false);
});
