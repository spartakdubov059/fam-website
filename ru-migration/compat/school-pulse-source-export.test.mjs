import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresSchoolPulseSnapshotReader, exportLegacySchoolPulse } from './school-pulse-source-export.mjs';

const school='school-a',admin='12345678-1234-4234-8234-123456789abc',student='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const announcementId='11111111-1111-4111-8111-111111111111',pollId='22222222-2222-4222-8222-222222222222';
const fixture=()=>({
  announcements:[{id:announcementId,school_id:school,author_id:admin,title:'Synthetic notice',body:'Synthetic notice body',
    kind:'news',event_starts_at:null,published_at:'2099-11-24T12:00:00.123456Z',expires_at:'2099-12-01T12:00:00.123456Z',
    created_at:'2099-11-24T11:00:00.123456Z'}],
  polls:[{id:pollId,school_id:school,author_id:admin,question:'Synthetic poll question',options:['Synthetic yes','Synthetic no'],
    closes_at:'2099-11-25T12:00:00.123456Z',created_at:'2099-11-24T12:00:00.123456Z'}],
  votes:[{poll_id:pollId,voter_id:student,choice_index:1,created_at:'2099-11-24T12:01:00.123456Z'}],
  profiles:[{id:admin,school_id:school},{id:student,school_id:school}],
});

function source(data,{mutateOnSecond=false,failTable=null}={}){
  let txCount=0,snapshot=null;const log=[];
  const pool={log,async connect(){return{async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN TRANSACTION')){
      txCount++;snapshot=structuredClone(data);
      if(mutateOnSecond&&txCount===2)snapshot.announcements[0].body+=' edited';
      return{rows:[]};
    }
    if(sql==='COMMIT'||sql==='ROLLBACK'){snapshot=null;return{rows:[]};}
    assert.ok(snapshot,'all source tables must share one repeatable-read transaction');
    if(sql.includes('FROM public.fam_school_announcements')){
      if(failTable==='announcements')throw Error('synthetic read failure');
      const[after,limit]=params;return{rows:snapshot.announcements.filter(row=>after===null||row.id>after)
        .sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
    }
    if(sql.includes('FROM public.fam_school_polls')){
      if(failTable==='polls')throw Error('synthetic read failure');
      const[after,limit]=params;return{rows:snapshot.polls.filter(row=>after===null||row.id>after)
        .sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
    }
    if(sql.includes('FROM public.fam_school_poll_votes')){
      if(failTable==='votes')throw Error('synthetic read failure');
      const[afterPoll,afterVoter,limit]=params;
      return{rows:snapshot.votes.filter(row=>afterPoll===null||row.poll_id>afterPoll
        ||(row.poll_id===afterPoll&&row.voter_id>afterVoter)).sort((a,b)=>a.poll_id.localeCompare(b.poll_id)
        ||a.voter_id.localeCompare(b.voter_id)).slice(0,limit)};
    }
    if(sql.includes('FROM public.profiles')){
      if(failTable==='profiles')throw Error('synthetic read failure');
      const ids=new Set(params[0]);return{rows:snapshot.profiles.filter(row=>ids.has(row.id))};
    }
    throw Error(`unexpected SQL: ${sql}`);
  },release(){log.push('RELEASE');}};}};
  pool.reader=createPostgresSchoolPulseSnapshotReader(pool);return pool;
}

test('reads announcements, polls, votes and only referenced profile keys in one bounded snapshot',async()=>{
  const pool=source(fixture()),snapshot=await pool.reader.readSnapshot({pageSize:1,maxRows:10});
  assert.equal(snapshot.ok,true,JSON.stringify(snapshot));
  assert.equal(snapshot.announcements.length,1);assert.equal(snapshot.polls.length,1);assert.equal(snapshot.votes.length,1);
  assert.deepEqual(snapshot.profiles,[{id:admin,school_id:school},{id:student,school_id:school}]);
  const profileSql=pool.log.find(sql=>sql.includes('FROM public.profiles'));
  assert.match(profileSql,/SELECT id,school_id FROM public\.profiles/);assert.doesNotMatch(profileSql,/email|first_name|last_name/i);
  assert.equal(pool.log[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(pool.log.at(-2),'COMMIT');assert.equal(pool.log.at(-1),'RELEASE');
});

test('exports mapped notices, polls and votes after matching complete snapshots',async()=>{
  const result=await exportLegacySchoolPulse({snapshotReader:source(fixture()).reader});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.source_tables.length,4);
  assert.deepEqual(result.row_counts,{announcements:1,polls:1,votes:1});
  assert.equal(result.mapping.announcements[0].body,'Synthetic notice body');
  assert.equal(result.mapping.votes[0].school_id,school);assert.equal(result.live_import_authorized,false);
});

test('rejects changed school pulse rows when the reader keeps a stale digest',async()=>{
  const original=source(fixture()).reader;
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,announcements:snapshot.announcements.map(row=>({...row,body:'Tampered notice'}))};
  }};
  assert.equal((await exportLegacySchoolPulse({snapshotReader})).code,'INVALID_SCHOOL_PULSE_SOURCE_SNAPSHOT');
});

test('rejects source drift, unmapped author schools and read failures with rollback',async()=>{
  assert.equal((await exportLegacySchoolPulse({snapshotReader:source(fixture(),{mutateOnSecond:true}).reader})).code,
    'SCHOOL_PULSE_SOURCE_CHANGED_DURING_EXPORT');
  const wrongSchool=fixture();wrongSchool.profiles[0].school_id='other-school';
  assert.equal((await exportLegacySchoolPulse({snapshotReader:source(wrongSchool).reader})).code,'INVALID_ANNOUNCEMENT_ROW');
  const failed=source(fixture(),{failTable:'votes'});
  assert.equal((await failed.reader.readSnapshot()).code,'POLL_VOTE_SOURCE_READ_FAILED');
  assert.equal(failed.log.at(-2),'ROLLBACK');assert.equal(failed.log.at(-1),'RELEASE');
});
