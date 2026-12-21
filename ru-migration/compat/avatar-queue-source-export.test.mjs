import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPostgresAvatarQueueReader,exportLegacyAvatarQueue} from './avatar-queue-source-export.mjs';
import {legacyAvatarQueueDigest} from './avatar-review-migration.mjs';

const user='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row={id,user_id:user,image_path:`${user}/avatar_${user}_upload.webp`,status:'processing',attempts:2,
  next_attempt_at:'2026-11-24T11:00:00.123456Z',locked_until:null,last_reason_code:null,last_reason:null,
  created_at:'2026-11-24T11:00:00.123456Z',updated_at:'2026-11-24T11:01:00Z'};
const profile={id:user,school_id:'synthetic-school',pending_avatar_request_id:id};
function pool({missing=false}={}){
  const calls=[];
  return {calls,async connect(){return {async query(sql,args){
    calls.push(sql);
    if(sql.startsWith('SELECT')&&sql.includes('private.avatar_image_moderation_queue'))
      return {rows:args[0]===null?[row]:[]};
    if(sql.startsWith('SELECT id,school_id'))return {rows:missing?[]:[profile]};
    return {rows:[]};
  },release(){calls.push('release');}};}};
}
test('bounded read-only snapshot preserves microseconds and rejects missing profiles',async()=>{
  const source=pool();
  const result=await createPostgresAvatarQueueReader(source).readSnapshot({pageSize:1,maxRows:1});
  assert.equal(result.ok,true);
  assert.equal(result.rows[0].created_at,row.created_at);
  assert.equal(source.calls[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(source.calls.at(-2),'COMMIT');
  const invalid=pool({missing:true});
  assert.equal((await createPostgresAvatarQueueReader(invalid).readSnapshot()).ok,false);
  assert.equal(invalid.calls.at(-2),'ROLLBACK');
});
test('export requires unchanged snapshot and digest-bound review before reading private media',async()=>{
  const reader=createPostgresAvatarQueueReader(pool());
  const reviewManifest=[{queue_id:id,source_sha256:legacyAvatarQueueDigest(row),decision:'retain',reason_code:null,
    reviewed_by:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',reviewed_at:'2026-11-25T10:00:00Z'}];
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const bytes=Buffer.from('synthetic source'),target=Buffer.from('synthetic target');
  const token=hash(Buffer.from('fam-ru-avatar-review-v1:'+id)).slice(0,32);
  const imageId=`${token.slice(0,8)}-${token.slice(8,12)}-4${token.slice(13,16)}-8${token.slice(17,20)}-${token.slice(20,32)}`;
  const config={snapshotReader:reader,reviewManifest,readSourceObject:async()=>({bytes,contentType:'image/webp'}),
    mediaStore:{async put({sourceSha256}){return {key:`pending/${user}/${imageId}.webp`,contentType:'image/webp',
      bytes:target.length,sha256:hash(target),sourceSha256,created:true};},async get(){return target;},async delete(){}}};
  assert.equal((await exportLegacyAvatarQueue(config)).ok,true);
  assert.equal((await exportLegacyAvatarQueue({...config,reviewManifest:[]})).code,'AVATAR_REVIEW_MANIFEST_REQUIRED');
  let count=0;
  const changing={async readSnapshot(){const s=await reader.readSnapshot();return ++count===1?s:{...s,snapshotDigest:'0'.repeat(64)};}};
  assert.equal((await exportLegacyAvatarQueue({...config,snapshotReader:changing})).code,'INVALID_AVATAR_SOURCE_SNAPSHOT');
});

test('empty avatar source requires an exact snapshot-bound disposition',async()=>{
  const emptyPool={async connect(){return {async query(){return {rows:[]};},release(){}};}};
  const snapshotReader=createPostgresAvatarQueueReader(emptyPool);
  const snapshot=await snapshotReader.readSnapshot();
  assert.equal(snapshot.ok,true);
  const config={snapshotReader,reviewManifest:[]};
  assert.equal((await exportLegacyAvatarQueue(config)).code,'EMPTY_AVATAR_SOURCE_REQUIRES_DISPOSITION');
  const emptyDisposition={source_digest:snapshot.snapshotDigest,reviewed_by:'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    disposition:'no_rows_verified'};
  const result=await exportLegacyAvatarQueue({...config,emptyDisposition});
  assert.equal(result.code,'AVATAR_QUEUE_EMPTY_REVIEWED');assert.equal(result.live_import_authorized,false);
  assert.equal((await exportLegacyAvatarQueue({...config,emptyDisposition:{...emptyDisposition,source_digest:'0'.repeat(64)}})).ok,false);
  assert.equal((await exportLegacyAvatarQueue({...config,emptyDisposition:{...emptyDisposition,reviewed_by:'unknown'}})).ok,false);
});
