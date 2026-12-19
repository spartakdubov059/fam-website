import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresNotificationReadSnapshotReader, exportLegacyNotificationReads } from './notification-read-source-export.mjs';

const userA='12345678-1234-4234-8234-123456789abc';
const userB='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row=(user_id,notification_key,read_at='2026-12-01T10:00:00Z')=>({user_id,notification_key,read_at});
function source(rows,{mutateOnSecond=false,failRead=false}={}){
  let count=0,current=null;const log=[],queries=[];
  const pool={log,queries,async connect(){return{async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN TRANSACTION')){count++;current=structuredClone(rows);
      if(mutateOnSecond&&count===2)current[0].read_at='2026-12-01T10:00:01Z';return{rows:[]};}
    if(sql==='COMMIT'||sql==='ROLLBACK'){current=null;return{rows:[]};}
    queries.push({sql,params});if(failRead)throw Error('synthetic read failure');assert.ok(current);
    const[afterUser,afterKey,limit]=params;
    return{rows:current.filter(item=>afterUser===null||item.user_id>afterUser
      ||(item.user_id===afterUser&&item.notification_key>afterKey))
      .sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.notification_key.localeCompare(b.notification_key)).slice(0,limit)};
  },release(){log.push('RELEASE');}};}};
  pool.reader=createPostgresNotificationReadSnapshotReader(pool);return pool;
}

test('paginates by composite user/key and preserves PostgreSQL microseconds',async()=>{
  const pool=source([row(userA,'notice:a','2026-12-01T10:00:00.123456Z'),row(userA,'notice:b'),row(userB,'notice:a')]);
  const snapshot=await pool.reader.readSnapshot({pageSize:1,maxRows:10});
  assert.equal(snapshot.ok,true);assert.equal(snapshot.rows.length,3);
  assert.equal(snapshot.rows[0].read_at,'2026-12-01T10:00:00.123456Z');
  assert.equal(pool.queries.length,4,'three pages and a terminating page');
  assert.deepEqual(pool.queries.map(item=>item.params),[[null,null,1],[userA,'notice:a',1],[userA,'notice:b',1],[userB,'notice:a',1]]);
  assert.match(pool.queries[0].sql,/\(user_id,notification_key\) > \(\$1::uuid,\$2::text\)/);
  assert.equal(pool.log.at(-2),'COMMIT');assert.equal(pool.log.at(-1),'RELEASE');
});

test('exports mapped reads only from matching snapshots and never enables live import',async()=>{
  const pool=source([row(userA,'listing:notice-1','2026-12-01T10:00:00.123456Z')]);
  const result=await exportLegacyNotificationReads({snapshotReader:pool.reader});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.source_table,'public.notification_reads');
  assert.equal(result.row_count,1);assert.equal(result.mapping.rows[0].read_at,'2026-12-01T10:00:00.123456Z');
  assert.equal(result.live_import_authorized,false);assert.equal(result.mapping.live_import_authorized,false);
});

test('rejects changed notification reads when the reader keeps stale digests',async()=>{
  const original=source([row(userA,'notice')]).reader;
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,rows:snapshot.rows.map(item=>({...item,read_at:'2026-12-02T10:00:00Z'}))};
  }};
  assert.equal((await exportLegacyNotificationReads({snapshotReader})).code,'INVALID_NOTIFICATION_READ_SOURCE_SNAPSHOT');
});

test('refuses snapshot drift, source read failures, and malformed duplicate data',async()=>{
  assert.equal((await exportLegacyNotificationReads({snapshotReader:source([row(userA,'notice')],{mutateOnSecond:true}).reader})).code,
    'NOTIFICATION_READ_SOURCE_CHANGED_DURING_EXPORT');
  const broken=source([row(userA,'notice')],{failRead:true});
  assert.equal((await exportLegacyNotificationReads({snapshotReader:broken.reader})).code,'NOTIFICATION_READ_SOURCE_FAILED');
  assert.deepEqual(broken.log.slice(-2),['ROLLBACK','RELEASE']);
  assert.equal((await exportLegacyNotificationReads({snapshotReader:source([row(userA,'notice'),row(userA,'notice')]).reader})).code,
    'NOTIFICATION_READ_SOURCE_PAGINATION_INVALID');
});
