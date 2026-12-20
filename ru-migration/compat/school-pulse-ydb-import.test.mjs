import assert from 'node:assert/strict';
import test from 'node:test';
import { createSchoolPulseYdbImporter, toYdbSchoolPulseTimestamp } from './school-pulse-ydb-import.mjs';

const school='school-a',announcement='11111111-1111-4111-8111-111111111111';
const valid={ok:true,code:'SCHOOL_PULSE_MAPPING_READY',announcements:[{
  announcement_id:announcement,school_id:school,author_id:null,title:'Synthetic title',body:'Synthetic body',kind:'news',
  event_starts_at:null,published_at:'2026-11-24T12:00:00.123456Z',expires_at:'2026-12-01T12:00:00.654321Z',
  created_at:'2026-11-24T11:00:00.123456Z',
}],polls:[],votes:[],live_import_authorized:false};
const pollId='22222222-2222-4222-8222-222222222222';
const validPoll={poll_id:pollId,school_id:school,author_id:null,question:'Synthetic poll question',
  options_json:'["Option one","Option two"]',created_at:'2026-11-24T12:00:00.123456Z',closes_at:'2026-12-01T12:00:00.654321Z'};
const validVote={poll_id:pollId,voter_id:'33333333-3333-4333-8333-333333333333',school_id:school,
  choice_index:1,created_at:'2026-11-25T12:00:00.123456Z'};

test('YDB pulse timestamp conversion keeps microseconds and normalizes offsets',()=>{
  assert.equal(toYdbSchoolPulseTimestamp('2026-11-24T12:00:00.123456Z'),'2026-11-24T12:00:00.123456Z');
  assert.equal(toYdbSchoolPulseTimestamp('2026-11-24T15:00:00.123456+03:00'),'2026-11-24T12:00:00.123456Z');
  assert.throws(()=>toYdbSchoolPulseTimestamp('2026-02-30T12:00:00Z'),TypeError);
  assert.throws(()=>toYdbSchoolPulseTimestamp('2026-11-24T12:00:00.1234567Z'),TypeError);
  assert.throws(()=>toYdbSchoolPulseTimestamp('1969-12-31T23:59:59Z'),TypeError);
});

test('pulse import rejects an unapproved school before opening a transaction',async()=>{
  let queries=0;
  const sql=Object.assign(()=>{queries++;throw new Error('query must not run');},{begin:async callback=>{queries++;return callback(sql);}});
  const importer=createSchoolPulseYdbImporter(sql,{schoolIds:new Set(['school-b'])});
  assert.equal((await importer.importBatch(valid)).code,'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  assert.equal(queries,0);
});

test('pulse import fails closed on malformed, empty, or live-authorized plans',async()=>{
  let transactions=0;
  const sql=Object.assign(()=>{throw new Error('query must not run');},{begin:async callback=>{transactions++;return callback(sql);}});
  const importer=createSchoolPulseYdbImporter(sql,{schoolIds:new Set([school]),now:()=>Date.parse('2026-11-25T13:00:00Z')});
  assert.equal((await importer.importBatch({...valid,live_import_authorized:true})).code,'INVALID_SCHOOL_PULSE_IMPORT_PLAN');
  assert.equal((await importer.importBatch({...valid,announcements:[],polls:[],votes:[]})).code,'EMPTY_SCHOOL_PULSE_IMPORT');
  assert.equal((await importer.importBatch({...valid,announcements:[{...valid.announcements[0],created_at:'invalid'}]})).code,
    'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  assert.equal((await importer.importBatch({...valid,announcements:[{...valid.announcements[0],expires_at:'2026-11-24T11:59:59.999999Z'}]})).code,
    'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  assert.equal((await importer.importBatch({...valid,announcements:[{...valid.announcements[0],kind:'open_event'}]})).code,
    'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  assert.equal((await importer.importBatch({...valid,polls:[{...validPoll,closes_at:'2026-11-24T11:59:59.999999Z'}]})).code,
    'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  assert.equal((await importer.importBatch({...valid,polls:[{...validPoll,options_json:'["Same"," same "]'}]})).code,
    'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  assert.equal((await importer.importBatch({...valid,polls:[validPoll],votes:[{...validVote,created_at:'2026-11-24T11:59:59.999999Z'}]})).code,
    'SCHOOL_PULSE_IMPORT_LINK_MISMATCH');
  assert.equal((await importer.importBatch({...valid,polls:[validPoll],votes:[{...validVote,created_at:'2026-12-01T12:00:00.654321Z'}]})).code,
    'SCHOOL_PULSE_IMPORT_LINK_MISMATCH');
  assert.equal(transactions,0);
});


test('expired target TTL requires review before any write',async()=>{
  let transactions=0;
  const sql=Object.assign(()=>{throw Error('query must not run');},{begin:async()=>{transactions++;}});
  const plan={...valid,announcements:[],polls:[validPoll],votes:[validVote]};
  const make=now=>createSchoolPulseYdbImporter(sql,{schoolIds:new Set([school]),now:()=>now});
  const announcementDeadline=Date.parse(valid.announcements[0].expires_at)+86400001;
  assert.equal((await make(announcementDeadline).importBatch(valid)).code,'SCHOOL_PULSE_RETENTION_REVIEW_REQUIRED');
  const voteDeadline=Date.parse(validVote.created_at)+180*86400000+1;
  assert.equal((await make(voteDeadline).importBatch(plan)).code,'SCHOOL_PULSE_RETENTION_REVIEW_REQUIRED');
  assert.equal((await make(NaN).importBatch(valid)).code,'INVALID_SCHOOL_PULSE_IMPORT_CLOCK');
  assert.equal(transactions,0);
});

test('large poll votes resume in bounded batches without duplicating polls or accepting duplicate votes',async()=>{
  const votes=Array.from({length:501},(_,i)=>({...validVote,
    voter_id:`33333333-3333-4333-8333-${(i+1).toString(16).padStart(12,'0')}`}));
  const plan={...valid,announcements:[],polls:[validPoll],votes};
  let state={poll:false,votes:new Set()},transactions=0;
  const sql=()=>{throw Error('unexpected query');};
  sql.begin=async callback=>{
    if(++transactions===3)throw Error('interrupted');
    const working={poll:state.poll,votes:new Set(state.votes)};
    const tx=async(strings,...values)=>{
      const q=strings.join('?');
      if(q.includes('SELECT school_id FROM fam_user_profiles'))return [[{school_id:school}]];
      if(q.includes('SELECT poll_id FROM fam_school_polls'))return [working.poll?[{poll_id:pollId}]:[]];
      if(q.includes('INSERT INTO fam_school_polls')){working.poll=true;return [[]];}
      if(q.includes('FROM fam_school_polls')&&q.includes('AS school'))return [[{school:true,author:true,question:true,options:true,closes:true,created:true}]];
      if(q.includes('SELECT school_id,options_json FROM fam_school_polls'))return [working.poll?[{school_id:school,options_json:validPoll.options_json}]:[]];
      if(q.includes('SELECT poll_id FROM fam_school_poll_votes'))return [working.votes.has(values[1])?[{poll_id:pollId}]:[]];
      if(q.includes('INSERT INTO fam_school_poll_votes')){working.votes.add(values[1]);return [[]];}
      if(q.includes('FROM fam_school_poll_votes')&&q.includes('AS school'))return [[{school:true,choice:true,created:true}]];
      throw Error('unexpected query '+q);
    };
    const result=await callback(tx);state=working;return result;
  };
  const importer=createSchoolPulseYdbImporter(sql,{schoolIds:new Set([school]),now:()=>Date.parse('2026-11-25T13:00:00Z')});
  const bad={...plan,votes:[...votes,votes[0]]};
  assert.equal((await importer.importBatch(bad)).ok,false);assert.equal(transactions,0);
  const interrupted=await importer.importBatch(plan);
  assert.equal(interrupted.ok,false);assert.equal(interrupted.completed_batches,2);assert.equal(state.votes.size,250);
  const retry=await importer.importBatch(plan);
  assert.equal(retry.ok,true,JSON.stringify(retry));
  assert.deepEqual(retry.inserted,{announcements:0,polls:0,votes:251});
  assert.deepEqual(retry.unchanged,{announcements:0,polls:1,votes:250});
  assert.equal(state.votes.size,501);
});
