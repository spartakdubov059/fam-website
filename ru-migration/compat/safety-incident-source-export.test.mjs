import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresSafetyIncidentReader,exportLegacySafetyIncidents,safetyIncidentReviewDigest} from './safety-incident-source-export.mjs';

const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id='cccccccc-cccc-4ccc-8ccc-cccccccccccc',school='synthetic-school';
const row={id,school_id:school,pair_fingerprint:'a'.repeat(64),source_kind:'message',category:'targeted_harassment',
  severity:'medium',created_at:'2026-11-20T10:00:00.123456Z',reviewed_at:null,reviewed_by:null,actor_id:actor,
  target_id:target,source_origin:'fam.example.invalid',evidence_excerpt:'Synthetic excerpt'};
const linkedProfiles=[actor,target].map(user_id=>({user_id,school_id:school}));
const decisions=[{id,sha256:safetyIncidentReviewDigest(row),decision:'retain_minimized'}];
const nowMs=Date.parse('2026-12-16T00:00:00Z');
function reader(drift=false) {
  let round=0;
  return createPostgresSafetyIncidentReader({async connect(){return {async query(sql,params=[]){
    if(sql.startsWith('BEGIN')){round++;return {rows:[]};}
    if(sql.includes('FROM public.fam_safety_incidents'))return {rows:params[0]?[]:[{...row,severity:drift&&round>1?'high':row.severity}]};
    if(sql.includes('FROM public.profiles'))return {rows:[{id:actor,school_id:school},{id:target,school_id:school}]};
    return {rows:[]};
  },release(){}};}});
}
test('safety export requires exact review and linked school identities',async()=>{
  const result=await exportLegacySafetyIncidents({snapshotReader:reader(),linkedProfiles,decisions,nowMs,pageSize:1});
  assert.equal(result.ok,true);assert.equal(result.mapping.rows[0].incident_id,id);assert.equal(result.live_import_authorized,false);
  assert.equal((await exportLegacySafetyIncidents({snapshotReader:reader(),linkedProfiles,decisions:[],nowMs})).code,'SAFETY_REVIEW_REQUIRED');
  assert.equal((await exportLegacySafetyIncidents({snapshotReader:reader(),linkedProfiles:[],decisions,nowMs})).code,'SAFETY_INCIDENT_PROFILE_LINK_REQUIRED');
});
test('drift, expired retention and changed review fail closed; exclusions are counted',async()=>{
  assert.equal((await exportLegacySafetyIncidents({snapshotReader:reader(true),linkedProfiles,decisions,nowMs})).code,'SAFETY_SOURCE_CHANGED');
  assert.equal((await exportLegacySafetyIncidents({snapshotReader:reader(),linkedProfiles,decisions,nowMs:nowMs+100*86400000})).code,'SAFETY_RETENTION_REVIEW_REQUIRED');
  const excluded=await exportLegacySafetyIncidents({snapshotReader:reader(),linkedProfiles,decisions:[{...decisions[0],decision:'exclude'}],nowMs});
  assert.equal(excluded.excluded,1);assert.equal(excluded.mapping.rows.length,0);
  assert.equal((await exportLegacySafetyIncidents({snapshotReader:reader(),linkedProfiles,decisions:[{...decisions[0],sha256:'b'.repeat(64)}],nowMs})).code,'SAFETY_REVIEW_REQUIRED');
});
