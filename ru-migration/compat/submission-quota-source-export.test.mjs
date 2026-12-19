import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createPostgresSubmissionQuotaSnapshotReader,exportLegacySubmissionQuotas} from './submission-quota-source-export.mjs';
import {buildLegalConsultation} from '../app/backend/services/fam-legal-consultation.mjs';

const source='edededed-eded-4ded-8ded-edededed0101';
const target='edededed-eded-4ded-8ded-edededed0102';
const now=Date.parse('2026-12-01T12:00:00.000Z');
const school='lyceum_3';
const profile={id:source,school_id:school};
const link={source_user_id:source,user_id:target,issuer:'https://synthetic-id.invalid',subject:'synthetic-subject',school_id:school};
const quota=(kind='listing',count=6)=>({user_id:source,kind,window_started_at:'2026-12-01T11:30:00.123456Z',submission_count:count});
const message={user_id:source,last_sent_at:'2026-12-01T11:59:30.654321Z',count_last_minute:8};
const readerFor=snapshots=>({readSnapshot:async()=>snapshots.shift()??snapshots.at(-1)});
const snapshot=(overrides={})=>{
  const value={ok:true,sourceRows:[quota()],messageLimitRows:[],profiles:[profile],...overrides};
  value.snapshotDigest=createHash('sha256').update(JSON.stringify(['fam-ru-submission-quota-snapshot-v1',
    [value.sourceRows,value.messageLimitRows,value.profiles]])).digest('hex');
  return value;
};

function poolFor({quotaRows=[quota()],messageRows=[message],profiles=[profile],failAt=null}={}){
  const calls=[];let released=0;
  const client={async query(sql,values){
    calls.push({sql,values});
    if(sql.startsWith('BEGIN')||sql==='COMMIT'||sql==='ROLLBACK')return {rows:[]};
    if(sql.includes('private.content_rate_limits'))return {rows:quotaRows.filter(row=>!values[0]||row.user_id>values[0]
      ||(row.user_id===values[0]&&row.kind>values[1])).slice(0,values.at(-1))};
    if(sql.includes('public.message_limits'))return {rows:messageRows.filter(row=>!values[0]||row.user_id>values[0]).slice(0,values.at(-1))};
    if(sql.includes('public.profiles'))return {rows:profiles};
    throw new Error('unexpected SQL');
  },release(){released++;}};
  return {pool:{connect:async()=>client},calls,released:()=>released};
}

test('PostgreSQL reader uses read-only repeatable-read and only selects quota counters plus minimal profile links',async()=>{
  const fixture=poolFor(),reader=createPostgresSubmissionQuotaSnapshotReader(fixture.pool);
  const result=await reader.readSnapshot();
  assert.equal(result.ok,true);
  assert.equal(fixture.calls[0].sql,'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.ok(fixture.calls.some(call=>call.sql.includes('private.content_rate_limits')));
  assert.ok(fixture.calls.some(call=>call.sql.includes('public.message_limits')));
  assert.deepEqual(fixture.calls.find(call=>call.sql.includes('public.profiles')).values,[[source]]);
  assert.ok(fixture.calls.every(({sql})=>!/(email|auth\.users|password|token|metadata)/i.test(sql)));
  assert.equal(fixture.released(),1);
});

test('source export maps linked identities and merges message/content counters without enabling live import',async()=>{
  const data=snapshot({sourceRows:[quota(),quota('idea',2)],messageLimitRows:[message]});
  const first=data,second={...data};
  const result=await exportLegacySubmissionQuotas({snapshotReader:readerFor([first,second]),linkedProfiles:[link],now});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.live_import_authorized,false);
  assert.deepEqual(result.source_tables,['private.content_rate_limits','public.message_limits','public.profiles']);
  assert.deepEqual(result.mapping.rows,[
    {user_id:target,action:'idea',window_start:quota('idea').window_started_at,submission_count:2},
    {user_id:target,action:'listing',window_start:quota().window_started_at,submission_count:6},
    {user_id:target,action:'message',window_start:message.last_sent_at,submission_count:8},
  ]);
});

test('source reader keyset-paginates duplicate user quota kinds without skipping rows',async()=>{
  const fixture=poolFor({quotaRows:[quota('idea',2),quota('listing',6)]});
  const result=await createPostgresSubmissionQuotaSnapshotReader(fixture.pool).readSnapshot({pageSize:1});
  assert.equal(result.ok,true,JSON.stringify(result));
  const pages=fixture.calls.filter(call=>call.sql.includes('private.content_rate_limits'));
  assert.equal(pages.length,3,'a short page is followed by the terminating empty keyset page');
  assert.deepEqual(pages[1].values,[source,'idea',1]);
});

test('export fails closed on changed snapshots, missing identity links, school mismatch and bad source rows',async()=>{
  const good=snapshot();
  const changed=snapshot({sourceRows:[quota('listing',5)]});
  assert.equal((await exportLegacySubmissionQuotas({snapshotReader:readerFor([good,changed]),linkedProfiles:[link],now})).code,
    'SUBMISSION_QUOTA_SOURCE_CHANGED_DURING_EXPORT');
  assert.equal((await exportLegacySubmissionQuotas({snapshotReader:readerFor([good,good]),linkedProfiles:[],now})).code,
    'SUBMISSION_QUOTA_UNLINKED_ACCOUNT');
  assert.equal((await exportLegacySubmissionQuotas({snapshotReader:readerFor([good,good]),linkedProfiles:[{...link,school_id:'other'}],now})).code,
    'SUBMISSION_QUOTA_LINKED_PROFILES_INVALID');
  const bad=snapshot({sourceRows:[{...quota(),email:'private@example.invalid'}]});
  assert.equal((await exportLegacySubmissionQuotas({snapshotReader:readerFor([bad,bad]),linkedProfiles:[link],now})).code,
    'INVALID_SUBMISSION_QUOTA_SOURCE_SNAPSHOT');
});

test('reader rolls back and releases when a source query fails',async()=>{
  const calls=[];let released=0;
  const pool={connect:async()=>({query:async sql=>{calls.push(sql);if(sql.includes('private.content_rate_limits'))throw new Error('offline');return {rows:[]};},release(){released++;}})};
  const result=await createPostgresSubmissionQuotaSnapshotReader(pool).readSnapshot();
  assert.equal(result.code,'CONTENT_QUOTA_SOURCE_READ_FAILED');
  assert.ok(calls.includes('ROLLBACK'));
  assert.equal(released,1);
});

test('empty source is a no-op and maps as empty only when no live windows exist',async()=>{
  const empty=snapshot({sourceRows:[],messageLimitRows:[],profiles:[]});
  const result=await exportLegacySubmissionQuotas({snapshotReader:readerFor([empty,empty]),linkedProfiles:[],now});
  assert.equal(result.ok,true);
  assert.deepEqual(result.mapping.rows,[]);
});

test('LEGAL treats the exporter as student data and external processing, without authorizing release',()=>{
  const result=buildLegalConsultation({scope:'FAM_RU',branch:'codex/fam-ru-legal-preflight-20261203',revision:'a'.repeat(40),
    changedFiles:['ru-migration/compat/submission-quota-source-export.mjs']});
  assert.deepEqual(result.risk_categories,['external_processing','student_data_handling']);
  assert.equal(result.human_review_required,true);
  assert.equal(result.legal_opinion,false);
  assert.equal(result.release_authority,false);
});

test('synthetic quota integration is wired through the source exporter before YDB import',()=>{
  const source=readFileSync(new URL('./integration-synthetic-submission-quota-import.mjs',import.meta.url),'utf8');
  assert.match(source,/exportLegacySubmissionQuotas/);
  assert.match(source,/createSubmissionQuotaYdbImporter/);
});
