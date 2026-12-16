import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresAgentIdeaReader,exportLegacyAgentIdeas} from './agent-idea-source-export.mjs';
import {legacyAgentIdeaReviewDigest} from './agent-idea-migration.mjs';
const school='synthetic-school',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const row={id,title:'Синтетическая идея',summary:'Синтетическое описание идеи.',benefit:null,complexity:'small',risk:'low',
  evidence_kind:'hypothesis',evidence_summary:null,status:'pending',proposed_by:'fam_growth_agent',reviewed_by:null,
  reviewed_at:null,decision_note:null,created_at:'2026-11-20T10:00:00.123456Z',updated_at:'2026-11-20T10:00:00.123456Z',
  school_id:school,report_date:null,agent_rule_key:null};
function reader(drift=false) {
  let round=0;
  return createPostgresAgentIdeaReader({async connect(){return {async query(sql,params=[]){
    if(sql.startsWith('BEGIN')){round++;return {rows:[]};}
    if(sql.includes('FROM private.fam_agent_ideas'))return {rows:params[0]?[]:[{...row,title:drift&&round>1?'Изменённая идея':row.title}]};
    if(sql.includes('FROM public.schools'))return {rows:[{id:school}]};
    return {rows:[]};
  },release(){}};}});
}
const reviewManifest=[{source_id:id,source_sha256:legacyAgentIdeaReviewDigest(row),decision:'retain',reason_code:null}];
test('agent ideas export only after exact review and school reconciliation',async()=>{
  const result=await exportLegacyAgentIdeas({snapshotReader:reader(),linkedProfiles:[],reviewManifest,pageSize:1});
  assert.equal(result.ok,true);assert.equal(result.mapping.rows[0].source_updated_at,row.updated_at);
  assert.equal((await exportLegacyAgentIdeas({snapshotReader:reader(),linkedProfiles:[],reviewManifest:[]})).code,'AGENT_IDEA_REVIEW_REQUIRED');
});
test('agent idea export rejects source drift and stale review',async()=>{
  assert.equal((await exportLegacyAgentIdeas({snapshotReader:reader(true),linkedProfiles:[],reviewManifest})).code,'AGENT_IDEA_SOURCE_CHANGED');
  const stale=[{...reviewManifest[0],source_sha256:'a'.repeat(64)}];
  assert.equal((await exportLegacyAgentIdeas({snapshotReader:reader(),linkedProfiles:[],reviewManifest:stale})).code,'AGENT_IDEA_REVIEW_CONTENT_MISMATCH');
});
