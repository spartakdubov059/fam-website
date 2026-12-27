import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresMessageSnapshotReader, exportLegacyMessages } from './message-source-export.mjs';
import { legacyMessageReviewDigest } from './message-migration.mjs';

const sender='12345678-1234-4234-8234-123456789abc';
const receiver='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const listing='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const row=(id,overrides={})=>({id,sender_id:sender,receiver_id:receiver,listing_id:listing,
  body:'Синтетическое сообщение',is_read:true,created_at:'2026-12-01T10:00:00Z',...overrides});
const profiles=[{user_id:sender,school_id:'school-a'},{user_id:receiver,school_id:'school-a'}];
const listings=[{listing_id:listing,owner_id:receiver,school_id:'school-a'}];
const decisions=messages=>messages.map(item=>({source_id:item.id,source_sha256:legacyMessageReviewDigest(item),decision:'approved'}));
function source(rows,{mutateOnSecond=false,failRead=false}={}){
  let count=0,current=null;const log=[],queries=[];
  const pool={log,queries,async connect(){return{async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN TRANSACTION')){count++;current=structuredClone(rows);
      if(mutateOnSecond&&count===2)current[0].body+=' изменено';return{rows:[]};}
    if(sql==='SET LOCAL row_security = off')return{rows:[]};
    if(sql.includes('FROM public.listings')){queries.push({sql,params});return{rows:[]};}
    if(sql==='COMMIT'||sql==='ROLLBACK'){current=null;return{rows:[]};}
    queries.push({sql,params});if(failRead)throw Error('synthetic read failure');assert.ok(current);
    const[after,limit]=params;
    return{rows:current.filter(item=>after===null||item.id>after).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
  },release(){log.push('RELEASE');}};}};
  pool.reader=createPostgresMessageSnapshotReader(pool);return pool;
}

test('reads exact message fields in a bounded read-only repeatable-read snapshot',async()=>{
  const rows=[row('12345678-1234-4234-8234-123456789001'),row('12345678-1234-4234-8234-123456789002')];
  const pool=source(rows),snapshot=await pool.reader.readSnapshot({pageSize:1,maxRows:4});
  assert.equal(snapshot.ok,true);assert.equal(snapshot.messages.length,2);
  assert.equal(snapshot.messages[0].created_at,'2026-12-01T10:00:00Z');
  assert.ok(pool.queries.every(item=>item.sql.includes('FROM public.messages')));
  assert.equal(pool.log[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(pool.log.at(-2),'COMMIT');assert.equal(pool.log.at(-1),'RELEASE');
});

test('exports messages only with exact content review decisions and scoped participants',async()=>{
  const messages=[row('12345678-1234-4234-8234-123456789001',{created_at:'2026-12-01T10:00:00.123456Z'})];
  const snapshotReader=source(messages).reader;
  assert.equal((await exportLegacyMessages({snapshotReader,profiles,listings})).code,'MESSAGE_REVIEW_REQUIRED');
  const result=await exportLegacyMessages({snapshotReader,profiles,listings,reviewManifest:decisions(messages)});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.source_table,'public.messages');
  assert.equal(result.row_count,1);assert.equal(result.mapping.rows[0].body,messages[0].body);
  assert.equal(result.mapping.rows[0].created_at,'2026-12-01T10:00:00.123456Z');
  assert.equal(result.live_import_authorized,false);
});

test('rejects changed message rows when the reader keeps stale digests',async()=>{
  const original=source([row('12345678-1234-4234-8234-123456789001')]).reader;
  const tampered=[row('12345678-1234-4234-8234-123456789001',{body:'Подменённый текст'})];
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,messages:tampered};
  }};
  assert.equal((await exportLegacyMessages({snapshotReader,profiles,listings,reviewManifest:decisions(tampered)})).code,
    'INVALID_MESSAGE_SOURCE_SNAPSHOT');
});

test('refuses drift, source failures, stale review digests, and cross-school messages',async()=>{
  const messages=[row('12345678-1234-4234-8234-123456789001')];
  assert.equal((await exportLegacyMessages({snapshotReader:source(messages,{mutateOnSecond:true}).reader,
    profiles,listings,reviewManifest:decisions(messages)})).code,'MESSAGE_SOURCE_CHANGED_DURING_EXPORT');
  const failed=source(messages,{failRead:true});
  assert.equal((await exportLegacyMessages({snapshotReader:failed.reader,profiles,listings,reviewManifest:decisions(messages)})).code,
    'MESSAGE_SOURCE_READ_FAILED');
  assert.deepEqual(failed.log.slice(-2),['ROLLBACK','RELEASE']);
  const changed=[{...messages[0],body:'Изменённый текст'}];
  assert.equal((await exportLegacyMessages({snapshotReader:source(messages).reader,profiles,listings,
    reviewManifest:decisions(changed)})).code,'MESSAGE_REVIEW_CONTENT_MISMATCH');
  const otherProfiles=[...profiles,{user_id:receiver,school_id:'school-b'}];
  assert.equal((await exportLegacyMessages({snapshotReader:source(messages).reader,profiles:otherProfiles,listings,
    reviewManifest:decisions(messages)})).code,'INVALID_MESSAGE_PROFILES');
});

test('historical listing export checks source absence with row security disabled',async()=>{
  const messages=[row('12345678-1234-4234-8234-123456789001')];
  const proof={source_id:messages[0].id,source_sha256:legacyMessageReviewDigest(messages[0]),listing_id:listing,
    school_id:'school-a',decision:'retain_historical_reference'};
  const pool=source(messages);
  const missing=await exportLegacyMessages({snapshotReader:pool.reader,profiles,listings:[],
    reviewManifest:decisions(messages),orphanListingReviews:[proof]});
  assert.equal(missing.ok,true,JSON.stringify(missing));
  assert.ok(pool.log.includes('SET LOCAL row_security = off'));
  assert.ok(pool.queries.some(q=>q.sql.includes('FROM public.listings')));
  const existing={...pool.reader,verifyMissingListings:async()=>({ok:false,code:'HISTORICAL_LISTING_STILL_EXISTS'})};
  assert.equal((await exportLegacyMessages({snapshotReader:existing,profiles,listings:[],
    reviewManifest:decisions(messages),orphanListingReviews:[proof]})).code,'HISTORICAL_LISTING_STILL_EXISTS');
  const noVerifier={readSnapshot:pool.reader.readSnapshot};
  assert.equal((await exportLegacyMessages({snapshotReader:noVerifier,profiles,listings:[],
    reviewManifest:decisions(messages),orphanListingReviews:[proof]})).code,'HISTORICAL_LISTING_CHECK_REQUIRED');
});

test('source listing check fails closed on a present listing or database error',async()=>{
  for(const [result,expected] of [[{rows:[{id:listing}]},'HISTORICAL_LISTING_STILL_EXISTS'],[null,'HISTORICAL_LISTING_CHECK_FAILED']]){
    const log=[];
    const pool={async connect(){return{async query(sql){log.push(sql);
      if(sql.includes('FROM public.listings')){if(!result)throw Error('offline');return result;}return {rows:[]};},
      release(){log.push('RELEASE');}};}};
    const check=await createPostgresMessageSnapshotReader(pool).verifyMissingListings([listing]);
    assert.equal(check.code,expected);assert.ok(log.includes('ROLLBACK'));assert.equal(log.at(-1),'RELEASE');
  }
});
