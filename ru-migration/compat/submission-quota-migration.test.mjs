import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacySubmissionQuotas} from './submission-quota-migration.mjs';

const user='edededed-eded-4ded-8ded-edededed0001';
const now=Date.parse('2026-12-01T12:00:00.000Z');
const row=(kind,window_started_at='2026-12-01T11:30:00.000Z',submission_count=1)=>({user_id:user,kind,window_started_at,submission_count});

test('maps active listing, idea and message windows without resetting their original start time',()=>{
 const result=mapLegacySubmissionQuotas([row('listing'),row('idea'),row('message','2026-12-01T11:59:30.000Z',8)],{now});
 assert.equal(result.ok,true);
 assert.equal(result.live_import_authorized,false);
 assert.deepEqual(result.rows.map(({action,window_start,submission_count})=>({action,window_start,submission_count})),[
  {action:'idea',window_start:'2026-12-01T11:30:00.000Z',submission_count:1},
  {action:'listing',window_start:'2026-12-01T11:30:00.000Z',submission_count:1},
  {action:'message',window_start:'2026-12-01T11:59:30.000Z',submission_count:8},
 ]);
});

test('omits expired source windows and refuses future starts or counts outside source integer range',()=>{
 const result=mapLegacySubmissionQuotas([row('listing','2026-12-01T11:00:00.000Z'),row('message','2026-12-01T11:58:59.999Z')],{now});
 assert.equal(result.ok,true);
 assert.equal(result.expired_rows_omitted,2);
 assert.deepEqual(result.rows,[]);
 for(const invalid of [row('idea','2026-12-01T12:00:01.000Z'),row('listing','2026-12-01T11:30:00.000Z',2_147_483_648)])
  assert.equal(mapLegacySubmissionQuotas([invalid],{now}).ok,false);
});

test('preserves active source counts above the enforcement limit so target throttles remain exhausted',()=>{
 const result=mapLegacySubmissionQuotas([
  row('listing','2026-12-01T11:30:00.000Z',6),
  row('idea','2026-12-01T11:30:00.000Z',7),
  row('message','2026-12-01T11:59:30.000Z',9),
 ],{now});
 assert.equal(result.ok,true);
 assert.deepEqual(result.rows.map(({action,submission_count})=>({action,submission_count})),[
  {action:'idea',submission_count:7},
  {action:'listing',submission_count:6},
  {action:'message',submission_count:9},
 ]);
 assert.equal(mapLegacySubmissionQuotas([row('listing','2026-12-01T11:30:00.000Z',2_147_483_647)],{now}).rows[0].submission_count,2_147_483_647);
});

test('quota expiry decisions retain microseconds at the exact window boundary',()=>{
 const result=mapLegacySubmissionQuotas([
  row('listing','2026-12-01T11:00:00.000999Z'),
  row('idea','2026-12-01T11:00:00.000000Z'),
  row('message','2026-12-01T11:59:00.000999Z'),
 ],{now});
 assert.equal(result.ok,true);
 assert.equal(result.expired_rows_omitted,1);
 assert.deepEqual(result.rows.map(item=>item.action),['listing','message']);
 assert.equal(result.rows.find(item=>item.action==='listing').window_start,'2026-12-01T11:00:00.000999Z');
 assert.equal(mapLegacySubmissionQuotas([row('listing','2026-12-01T14:00:00.000001+02:00')],{now}).code,'INVALID_SUBMISSION_QUOTA_ROW');
});

test('quota expiry accepts an exact cutoff timestamp when millisecond now is insufficient',()=>{
 const pending=row('listing','2026-12-01T11:00:00.000999Z');
 const atBoundary=mapLegacySubmissionQuotas([pending],{now:'2026-12-01T12:00:00.000500Z'});
 const afterBoundary=mapLegacySubmissionQuotas([pending],{now:'2026-12-01T12:00:00.001000Z'});
 assert.deepEqual(atBoundary.rows.map(item=>item.window_start),[pending.window_started_at]);
 assert.equal(afterBoundary.expired_rows_omitted,1);
 assert.equal(mapLegacySubmissionQuotas([pending],{now:'2026-12-01T12:00:00.0000001Z'}).code,'INVALID_SUBMISSION_QUOTA_ROWS');
});

test('reconciles the separate source message counter with the content quota without double-counting sends',()=>{
 const content=row('message','2026-12-01T11:59:10.000Z',7);
 const messageLimit={user_id:user,last_sent_at:'2026-12-01T11:59:40.000Z',count_last_minute:6};
 const result=mapLegacySubmissionQuotas([content],{now,messageLimitRows:[messageLimit]});
 assert.equal(result.ok,true);
 assert.deepEqual(result.rows,[{user_id:user,action:'message',window_start:messageLimit.last_sent_at,submission_count:7}]);
 const expired=mapLegacySubmissionQuotas([],{now,messageLimitRows:[{...messageLimit,last_sent_at:'2026-12-01T11:59:00.000Z'}]});
 assert.equal(expired.expired_rows_omitted,1);
 assert.deepEqual(expired.rows,[]);
});

test('rejects malformed, future, or duplicate source message-limit state',()=>{
 const messageLimit={user_id:user,last_sent_at:'2026-12-01T11:59:30.000Z',count_last_minute:8};
 for(const rows of [[{...messageLimit,extra:true}],[{...messageLimit,last_sent_at:'2026-12-01T12:00:01.000Z'}],
   [{...messageLimit,count_last_minute:2_147_483_648}],[messageLimit,messageLimit]]){
  assert.equal(mapLegacySubmissionQuotas([],{now,messageLimitRows:rows}).ok,false);
 }
});

test('rejects unexpected fields, unknown actions, malformed timestamps, duplicate keys and invalid identity',()=>{
 for(const input of [null,[null],[{...row('listing'),email:'synthetic@example.invalid'}],[row('avatar')],
  [row('listing','2026-02-30T11:00:00.000Z')],[row('listing'),row('listing')],
  [{...row('idea'),user_id:user.toUpperCase()}],Array.from({length:10001},()=>row('idea'))])
  assert.equal(mapLegacySubmissionQuotas(input,{now}).ok,false);
});

test('quota mapper fields align with source and target schema and source window rules',()=>{
 const source=readFileSync(new URL('../../supabase/migrations/20261108004943_enforce_server_side_content_moderation.sql',import.meta.url),'utf8');
 const target=readFileSync(new URL('../app/backend/schema/28_submission_quotas.yql',import.meta.url),'utf8');
 for(const field of ['user_id','kind','window_started_at','submission_count'])assert.match(source,new RegExp(`\\b${field}\\b`,'i'));
 assert.match(source,/submission_count\s+integer\s+not null\s+default 0\s+check\s*\(submission_count\s*>=\s*0\)/i);
 const messageSource=readFileSync(new URL('../../supabase/migrations/20261108001707_move_message_rate_limit_to_private_schema.sql',import.meta.url),'utf8');
 for(const field of ['user_id','last_sent_at','count_last_minute'])assert.match(messageSource,new RegExp(`\\b${field}\\b`,'i'));
 assert.match(messageSource,/last_sent_at\s*>\s*now\(\)\s*-\s*interval\s+'1 minute'/i);
 assert.match(messageSource,/current_count\s*<=\s*8/i);
 for(const field of ['user_id','action','window_start','submission_count'])assert.match(target,new RegExp(`\\b${field}\\b`,'i'));
 assert.match(source,/window_started_at\s*\+\s*v_window\s*>\s*now\(\)/i);
 assert.match(target,/TTL\s*=\s*Interval\("P2D"\) ON window_start/i);
});
