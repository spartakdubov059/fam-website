import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacySchoolPulse} from './school-pulse-migration.mjs';

const school='lyceum_3';
const admin='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const voter='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const outsider='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const noticeId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const eventNoticeId='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const pollId='ffffffff-ffff-4fff-8fff-ffffffffffff';
const stamp='2099-11-24T12:00:00.123456Z';
const fixture=()=>({
  input:{
    announcements:[
      {id:noticeId,school_id:school,author_id:null,title:'synthetic notice',body:'synthetic text',kind:'news',event_starts_at:null,
        published_at:'2099-11-24T12:01:00.123456Z',expires_at:'2099-12-08T12:01:00.123456Z',created_at:stamp},
      {id:eventNoticeId,school_id:school,author_id:admin,title:'synthetic event',body:'synthetic event body',kind:'open_event',
        event_starts_at:'2099-11-25T12:00:00.000001Z',published_at:stamp,expires_at:'2099-11-26T00:00:00.000000Z',created_at:'2099-11-24T11:59:59.999999Z'},
    ],
    polls:[{id:pollId,school_id:school,author_id:null,question:'synthetic question',
      options:['synthetic yes','synthetic no','synthetic later'],created_at:stamp,closes_at:'2099-11-25T12:00:00.123456Z'}],
    votes:[{poll_id:pollId,voter_id:voter,choice_index:2,created_at:'2099-11-24T12:00:00.123457Z'}],
  },
  profiles:[{user_id:admin,school_id:school},{user_id:voter,school_id:school},{user_id:outsider,school_id:'gymnasium_4'}],
});

test('maps school notices, polls and votes while preserving nullable authors and microsecond timestamps',()=>{
  const {input,profiles}=fixture(),result=mapLegacySchoolPulse(input,{profiles});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.live_import_authorized,false);
  assert.deepEqual(result.announcements.map(row=>row.announcement_id),[noticeId,eventNoticeId].sort());
  assert.equal(result.announcements.find(row=>row.announcement_id===noticeId).author_id,null);
  assert.equal(result.announcements.find(row=>row.announcement_id===noticeId).created_at,stamp);
  assert.equal(result.polls[0].author_id,null);
  assert.equal(result.polls[0].created_at,stamp);
  assert.equal(result.votes[0].school_id,school,'vote school is derived from its reconciled poll');
  assert.equal(result.votes[0].created_at,'2099-11-24T12:00:00.123457Z');
  assert.deepEqual(JSON.parse(result.polls[0].options_json),input.polls[0].options);
});

test('rejects malformed manifests and counts text by Unicode characters like the source database',()=>{
  const {input,profiles}=fixture();
  for(const [manifest,options] of [[null,{profiles}],[{...input,unknown:[]},{profiles}],[input,null],[input,{profiles,extra:true}]])
    assert.equal(mapLegacySchoolPulse(manifest,options).ok,false);
  const unicode=fixture();
  unicode.input.polls[0].options=['😀'.repeat(70),'synthetic no','synthetic maybe'];
  const mappedUnicode=mapLegacySchoolPulse(unicode.input,{profiles:unicode.profiles});
  assert.equal(mappedUnicode.ok,true,JSON.stringify(mappedUnicode));
});

for(const [name,mutate,code] of [
  ['author from another school',x=>x.input.announcements[0].author_id=outsider,'INVALID_ANNOUNCEMENT_ROW'],
  ['announcement with absent creation time',x=>delete x.input.announcements[0].created_at,'INVALID_ANNOUNCEMENT_ROW'],
  ['duplicate announcement id',x=>x.input.announcements.push({...x.input.announcements[0]}),'DUPLICATE_ANNOUNCEMENT_ID'],
  ['out of range announcement retention',x=>x.input.announcements[0].expires_at='2100-03-01T12:01:00.123456Z','INVALID_ANNOUNCEMENT_TIME_RANGE'],
  ['invalid event start',x=>x.input.announcements[1].event_starts_at='2099-11-20T12:00:00.000000Z','INVALID_ANNOUNCEMENT_EVENT_TIME'],
  ['too few poll options',x=>x.input.polls[0].options=['synthetic yes'],'INVALID_POLL_ROW'],
  ['duplicate options',x=>x.input.polls[0].options=['synthetic yes','Synthetic Yes'],'DUPLICATE_POLL_OPTION'],
  ['duplicate poll id',x=>x.input.polls.push({...x.input.polls[0]}),'DUPLICATE_POLL_ID'],
  ['vote points to unknown poll',x=>x.input.votes[0].poll_id=noticeId,'UNKNOWN_VOTE_POLL'],
  ['vote from another school',x=>x.input.votes[0].voter_id=outsider,'POLL_VOTE_LINK_MISMATCH'],
  ['vote choice exceeds poll options',x=>x.input.votes[0].choice_index=3,'POLL_VOTE_LINK_MISMATCH'],
  ['duplicate vote',x=>x.input.votes.push({...x.input.votes[0]}),'DUPLICATE_POLL_VOTE'],
  ['vote timestamp before poll',x=>x.input.votes[0].created_at='2099-11-24T11:59:59.000000Z','POLL_VOTE_TIME_RANGE'],
])test(`mapper rejects ${name}`,()=>{
  const x=fixture();mutate(x);
  assert.equal(mapLegacySchoolPulse(x.input,{profiles:x.profiles}).code,code);
});

test('school pulse mapper fields stay aligned with source and target DDL',()=>{
  const source=readFileSync(new URL('../../supabase/migrations/20261112231634_fam_announcements_open_events_school_polls.sql',import.meta.url),'utf8');
  const expanded=readFileSync(new URL('../../supabase/migrations/20261120045732_expand_school_poll_options.sql',import.meta.url),'utf8');
  const target=readFileSync(new URL('../app/backend/schema/15_school_pulse.yql',import.meta.url),'utf8');
  const authorMigrations=readFileSync(new URL('../app/backend/schema/43_announcement_nullable_author.yql',import.meta.url),'utf8')
    +readFileSync(new URL('../app/backend/schema/44_poll_nullable_author.yql',import.meta.url),'utf8');
  const createdAtMigration=readFileSync(new URL('../app/backend/schema/45_announcement_created_at.yql',import.meta.url),'utf8');
  for(const field of ['school_id','author_id','title','body','kind','event_starts_at','published_at','expires_at','created_at','question','options','closes_at','poll_id','voter_id','choice_index']){
    assert.match(source+expanded,new RegExp(`\\b${field}\\b`,'i'));
    const targetField=field==='options'?'options_json':field;
    assert.match(target+createdAtMigration,new RegExp(`\\b${targetField}\\b`,'i'));
  }
  assert.match(expanded,/jsonb_array_length\(options\) between 2 and 8/i);
  assert.match(expanded,/choice_index between 0 and 7/i);
  assert.match(authorMigrations,/fam_school_announcements ALTER COLUMN author_id DROP NOT NULL/);
  assert.match(authorMigrations,/fam_school_polls ALTER COLUMN author_id DROP NOT NULL/);
});

test('synthetic YDB rehearsal connects the source pulse snapshot to the transactional importer',()=>{
  const integration=readFileSync(new URL('./integration-synthetic-school-pulse-import.mjs',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(integration.includes("import { exportLegacySchoolPulse } from './school-pulse-source-export.mjs'"));
  assert.ok(integration.includes('return exportLegacySchoolPulse('));
  assert.ok(integration.includes('importer.importBatch(mapped)'));
  assert.ok(workflow.includes('integration-synthetic-school-pulse-import.mjs'));
});
