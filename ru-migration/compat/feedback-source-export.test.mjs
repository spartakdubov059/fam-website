import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresFeedbackSnapshotReader, exportLegacyFeedback, legacyFeedbackReviewDigest } from './feedback-source-export.mjs';

const user='12345678-1234-4234-8234-123456789abc';
const event='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row=(id,overrides={})=>({id,event_id:event,user_id:user,stars:5,text:'Синтетический отзыв',created_at:'2026-12-01T10:00:00Z',...overrides});
const catalogs={profiles:[{user_id:user}],listings:[{id:event}]};
const review=rows=>rows.map(item=>({source_id:item.id,source_sha256:legacyFeedbackReviewDigest(item),decision:'approved'}));
function source(rows,{mutateOnSecond=false,failRead=false}={}){
  let count=0,current=null;const log=[],queries=[];
  const pool={log,queries,async connect(){return{async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN TRANSACTION')){count++;current=structuredClone(rows);
      if(mutateOnSecond&&count===2)current[0].text+=' изменено';return{rows:[]};}
    if(sql==='COMMIT'||sql==='ROLLBACK'){current=null;return{rows:[]};}
    queries.push({sql,params});if(failRead)throw Error('synthetic read failure');assert.ok(current);
    const[after,limit]=params;
    return{rows:current.filter(item=>after===null||item.id>after).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
  },release(){log.push('RELEASE');}};}};
  pool.reader=createPostgresFeedbackSnapshotReader(pool);return pool;
}

test('reads feedback fields in a bounded read-only repeatable-read snapshot and preserves nulls',async()=>{
  const rows=[row('12345678-1234-4234-8234-123456789001',{text:null,created_at:null}),
    row('12345678-1234-4234-8234-123456789002')];
  const pool=source(rows),snapshot=await pool.reader.readSnapshot({pageSize:1,maxRows:4});
  assert.equal(snapshot.ok,true);assert.equal(snapshot.feedbacks.length,2);
  assert.equal(snapshot.feedbacks[0].text,null);assert.equal(snapshot.feedbacks[0].created_at,null);
  assert.ok(pool.queries.every(item=>item.sql.includes('FROM public.feedbacks')));
  assert.equal(pool.log[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(pool.log.at(-2),'COMMIT');assert.equal(pool.log.at(-1),'RELEASE');
});

test('requires a current per-row review digest before mapping feedback',async()=>{
  const rows=[row('12345678-1234-4234-8234-123456789001')];
  const snapshotReader=source(rows).reader;
  assert.equal((await exportLegacyFeedback({snapshotReader,...catalogs})).code,'FEEDBACK_REVIEW_REQUIRED');
  const result=await exportLegacyFeedback({snapshotReader,...catalogs,reviewManifest:review(rows)});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.source_table,'public.feedbacks');
  assert.equal(result.mapping.rows[0].text,rows[0].text);assert.equal(result.live_import_authorized,false);
});

test('rejects changed feedback rows when the reader keeps stale digests',async()=>{
  const original=source([row('12345678-1234-4234-8234-123456789001')]).reader;
  const tampered=[row('12345678-1234-4234-8234-123456789001',{text:'Подменённый текст'})];
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,feedbacks:tampered};
  }};
  assert.equal((await exportLegacyFeedback({snapshotReader,...catalogs,reviewManifest:review(tampered)})).code,
    'INVALID_FEEDBACK_SOURCE_SNAPSHOT');
});

test('rejects drift, invalid review, changed content, and source failures',async()=>{
  const rows=[row('12345678-1234-4234-8234-123456789001')];
  assert.equal((await exportLegacyFeedback({snapshotReader:source(rows,{mutateOnSecond:true}).reader,...catalogs,
    reviewManifest:review(rows)})).code,'FEEDBACK_SOURCE_CHANGED_DURING_EXPORT');
  assert.equal((await exportLegacyFeedback({snapshotReader:source(rows).reader,...catalogs,
    reviewManifest:[...review(rows),...review(rows)]})).code,'INVALID_FEEDBACK_REVIEW_MANIFEST');
  const changed=[{...rows[0],text:'Новое содержание'}];
  assert.equal((await exportLegacyFeedback({snapshotReader:source(rows).reader,...catalogs,
    reviewManifest:review(changed)})).code,'FEEDBACK_REVIEW_CONTENT_MISMATCH');
  const failed=source(rows,{failRead:true});
  assert.equal((await exportLegacyFeedback({snapshotReader:failed.reader,...catalogs,reviewManifest:review(rows)})).code,
    'FEEDBACK_SOURCE_READ_FAILED');
  assert.deepEqual(failed.log.slice(-2),['ROLLBACK','RELEASE']);
});
