import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresEventRegistrationSnapshotReader, exportLegacyEventRegistrations } from './event-registration-source-export.mjs';

const event='12345678-1234-4234-8234-123456789abc';
const owner='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userA='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userB='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const school='school-a';
const fixture=()=>({
  registrations:[
    {id:'11111111-1111-4111-8111-111111111111',event_id:event,user_id:userA,status:'pending',created_at:null},
    {id:'22222222-2222-4222-8222-222222222222',event_id:event,user_id:userB,status:'pending',created_at:'2026-12-01T10:00:00.123456Z'},
  ],
  events:[{id:event,user_id:owner,school_id:school,is_event:true,event_type:'request',max_seats:0}],
  profiles:[{id:owner,school_id:school},{id:userA,school_id:school},{id:userB,school_id:school}],
  occupancy:[{event_id:event,taken:2}],
});

function source(data,{mutateOnSecond=false,failTable=null}={}){
  let txCount=0,snapshot=null;const log=[];
  const pool={log,async connect(){return{async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN TRANSACTION')){
      txCount++;snapshot=structuredClone(data);
      if(mutateOnSecond&&txCount===2)snapshot.registrations[0].status='cancelled';
      return{rows:[]};
    }
    if(sql==='COMMIT'||sql==='ROLLBACK'){snapshot=null;return{rows:[]};}
    assert.ok(snapshot,'all reads must share one transaction snapshot');
    if(sql.includes('FROM public.event_registrations')){
      if(failTable==='registrations')throw Error('synthetic registration read failure');
      const[after,limit]=params;
      return{rows:snapshot.registrations.filter(row=>after===null||row.id>after)
        .sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
    }
    if(sql.includes('FROM public.event_occupancy')){
      if(failTable==='occupancy')throw Error('synthetic occupancy read failure');
      const[after,limit]=params;
      return{rows:snapshot.occupancy.filter(row=>after===null||row.event_id>after)
        .sort((a,b)=>a.event_id.localeCompare(b.event_id)).slice(0,limit)};
    }
    if(sql.includes('FROM public.listings')){
      if(failTable==='events')throw Error('synthetic event listing read failure');
      const ids=new Set(params[0]);return{rows:snapshot.events.filter(row=>ids.has(row.id))};
    }
    if(sql.includes('FROM public.profiles')){
      if(failTable==='profiles')throw Error('synthetic profile read failure');
      const ids=new Set(params[0]);return{rows:snapshot.profiles.filter(row=>ids.has(row.id))};
    }
    throw Error(`unexpected SQL: ${sql}`);
  },release(){log.push('RELEASE');}};}};
  pool.reader=createPostgresEventRegistrationSnapshotReader(pool);return pool;
}

test('reads registrations, source counters, event listings and minimal profiles in one bounded snapshot',async()=>{
  const pool=source(fixture()),snapshot=await pool.reader.readSnapshot({pageSize:1,maxRows:10});
  assert.equal(snapshot.ok,true,JSON.stringify(snapshot));
  assert.equal(snapshot.registrations.length,2);assert.equal(snapshot.occupancy.length,1);
  assert.equal(snapshot.registrations[0].created_at,null);
  assert.deepEqual(snapshot.profiles.map(row=>Object.keys(row)),[['id','school_id'],['id','school_id'],['id','school_id']]);
  assert.equal(pool.log[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.ok(pool.log.includes('COMMIT'));assert.equal(pool.log.at(-1),'RELEASE');
  assert.equal(pool.log.filter(sql=>sql.startsWith('BEGIN TRANSACTION')).length,1);
});

test('exports registrations with source IDs and exact occupancy reconciliation',async()=>{
  const result=await exportLegacyEventRegistrations({snapshotReader:source(fixture()).reader});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.source_tables.length,4);assert.equal(result.row_count,2);
  assert.equal(result.mapping.rows[0].created_at,null);
  assert.equal(result.occupancy.rows[0].taken,2);
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.mapping.live_import_authorized,false);
});

test('rejects source drift, inconsistent occupancy, and broken reads without partial snapshots',async()=>{
  assert.equal((await exportLegacyEventRegistrations({snapshotReader:source(fixture(),{mutateOnSecond:true}).reader})).code,
    'EVENT_REGISTRATION_SOURCE_CHANGED_DURING_EXPORT');
  const inconsistent=fixture();inconsistent.occupancy[0].taken=1;
  assert.equal((await exportLegacyEventRegistrations({snapshotReader:source(inconsistent).reader})).code,'EVENT_OCCUPANCY_MISMATCH');
  const failed=source(fixture(),{failTable:'profiles'});
  assert.equal((await failed.reader.readSnapshot()).code,'EVENT_REGISTRATION_SOURCE_READ_FAILED');
  assert.equal(failed.log.at(-2),'ROLLBACK');assert.equal(failed.log.at(-1),'RELEASE');
});

test('rejects event source rows whose content does not match the reader digest',async()=>{
  const original=source(fixture()).reader;
  const reader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,events:snapshot.events.map(row=>({...row,school_id:'tampered-school'}))};
  }};
  assert.equal((await exportLegacyEventRegistrations({snapshotReader:reader})).code,
    'EVENT_REGISTRATION_SOURCE_DIGEST_MISMATCH');
});
