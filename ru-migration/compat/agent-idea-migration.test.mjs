import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {legacyAgentIdeaReviewDigest,mapLegacyAgentIdeas} from './agent-idea-migration.mjs';
import {createAgentIdeaYdbImporter} from './agent-idea-ydb-import.mjs';

const school='synthetic-agent-school',reviewer='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const pendingId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',approvedId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const profiles=[{user_id:reviewer,school_id:school}],schools=[{school_id:school}];
const idea=(id=pendingId)=>({id,school_id:school,report_date:'2026-11-20',agent_rule_key:'engagement_opportunity',
 title:'Синтетическое предложение',summary:'Длинное синтетическое описание предложения.',benefit:null,complexity:'small',risk:'low',
 evidence_kind:'hypothesis',evidence_summary:null,status:'pending',proposed_by:'fam_growth_agent',reviewed_by:null,reviewed_at:null,
 decision_note:null,created_at:'2026-11-20T10:00:00.123456Z',updated_at:'2026-11-20T10:00:00.123456Z'});
const review=(row,decision='retain',reason_code=null)=>({source_id:row.id,source_sha256:legacyAgentIdeaReviewDigest(row),decision,reason_code});

test('agent idea mapper preserves nullable source fields and update time after content review',()=>{
 const row=idea(),mapped=mapLegacyAgentIdeas([row],{profiles,schools,reviewManifest:[review(row)]});
 assert.deepEqual(mapped,{ok:true,code:'AGENT_IDEA_MAPPING_READY',live_import_authorized:false,excluded:[],rows:[{
  id:pendingId,school_id:school,report_date:row.report_date,agent_rule_key:row.agent_rule_key,title:row.title,summary:row.summary,benefit:null,
  complexity:row.complexity,risk:row.risk,evidence_kind:row.evidence_kind,evidence_summary:null,proposed_by:row.proposed_by,status:'pending',
  reviewed_by:null,reviewed_at:null,decision_note:null,created_at:row.created_at,source_updated_at:row.updated_at}]});
});

test('mapper retains legacy unscoped ideas privately and records reviewed exclusions without copying operational tasks',()=>{
 const global=idea(approvedId);global.school_id=null;global.report_date=null;global.agent_rule_key=null;global.benefit='Potential benefit';
 global.status='approved';global.reviewed_by=reviewer;global.reviewed_at='2026-11-20T11:00:00Z';global.decision_note='Synthetic human review';
 const completed=idea('dddddddd-dddd-4ddd-8ddd-dddddddddddd');completed.status='completed';
 const mapped=mapLegacyAgentIdeas([global,completed],{profiles,schools,reviewManifest:[review(global),review(completed,'exclude','legacy_operational_state')]});
 assert.equal(mapped.ok,true);assert.equal(mapped.rows.length,1);assert.equal(mapped.rows[0].school_id,null);
 assert.deepEqual(mapped.excluded,[{source_id:completed.id,reason_code:'legacy_operational_state'}]);
});

for(const [name,mutate,code] of [
 ['missing review decision',row=>({rows:[row],reviews:[]}),'AGENT_IDEA_REVIEW_REQUIRED'],
 ['stale content digest',row=>({rows:[{...row,title:'Changed after review'}],reviews:[review(row)]}),'AGENT_IDEA_REVIEW_CONTENT_MISMATCH'],
 ['unknown school',row=>({rows:[{...row,school_id:'synthetic-unknown-school'}],reviews:[review({...row,school_id:'synthetic-unknown-school'})]}),'UNKNOWN_AGENT_IDEA_SCHOOL'],
 ['reviewer from another school',row=>{const changed={...row,status:'approved',reviewed_by:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',reviewed_at:'2026-11-20T11:00:00Z'};return {rows:[changed],reviews:[review(changed)]};},'AGENT_IDEA_REVIEWER_SCOPE_MISMATCH'],
 ['invalid pending review state',row=>{const changed={...row,reviewed_by:reviewer};return {rows:[changed],reviews:[review(changed)]};},'INVALID_PENDING_AGENT_IDEA_REVIEW_STATE'],
 ['updated before creation',row=>{const changed={...row,updated_at:'2026-11-19T10:00:00Z'};return {rows:[changed],reviews:[review(changed)]};},'INVALID_AGENT_IDEA_ROW'],
 ['unexpected source field',row=>{const changed={...row,student_email:'x@example.invalid'};return {rows:[changed],reviews:[review(row)]};},'INVALID_AGENT_IDEA_ROW'],
])test(`agent idea mapper rejects ${name}`,()=>{
 const row=idea(),result=mutate(row);assert.equal(mapLegacyAgentIdeas(result.rows,{profiles,schools,reviewManifest:result.reviews}).code,code);
});

test('agent idea YDB importer is transactional, exact-replay idempotent and never starts legacy tasks',async()=>{
 const source=idea(),mapped=mapLegacyAgentIdeas([source],{profiles,schools,reviewManifest:[review(source)]});
 const state=new Map();let plan=mapped;
 const query=async(strings,...values)=>{
  const sql=strings.join('?');
  if(sql.includes('FROM fam_user_profiles'))return [[{school_id:school}]];
  if(sql.includes('SELECT id FROM fam_agent_ideas'))return state.has(values[0])?[[{id:values[0]}]]:[[]];
  if(sql.includes('exact_school')){
   const current=state.get(values.at(-1)),candidate=plan.rows.find(row=>row.id===values.at(-1));
   if(!current||!candidate)return [[]];
   const fields=['school_id','report_date','agent_rule_key','title','summary','benefit','complexity','risk','evidence_kind','evidence_summary',
    'proposed_by','status','reviewed_by','reviewed_at','decision_note','created_at','source_updated_at'];
   const equal=fields.every(field=>current[field]===candidate[field]);
   return [[Object.fromEntries([...sql.matchAll(/AS (exact_[a-z_]+)/g)].map(match=>[match[1],equal]))]];
  }
  if(sql.includes('INSERT INTO fam_agent_ideas')){state.set(values[0],{...plan.rows.find(row=>row.id===values[0])});return [[{}]];}
  throw new Error(`unexpected query: ${sql}`);
 };
 query.begin=async fn=>{const before=new Map(state);try{return await fn(query);}catch(error){state.clear();for(const [key,value]of before)state.set(key,value);throw error;}};
 const importer=createAgentIdeaYdbImporter(query);
 assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'AGENT_IDEA_BATCH_IMPORTED',inserted:1,unchanged:0,excluded:0,live_import_authorized:false});
 assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'AGENT_IDEA_BATCH_IMPORTED',inserted:0,unchanged:1,excluded:0,live_import_authorized:false});
 plan={...mapped,rows:[{...mapped.rows[0],title:'Изменённый текст'}]};
 assert.equal((await importer.importBatch(plan)).code,'AGENT_IDEA_TARGET_CONFLICT');
 assert.equal(state.get(pendingId).title,source.title);
 assert.doesNotMatch(readFileSync(new URL('./agent-idea-ydb-import.mjs',import.meta.url),'utf8'),/INSERT\s+INTO\s+fam_agent_tasks/);
});

test('agent idea schema and disposable YDB workflow preserve nullable fields without resuming tasks',()=>{
 const schema=readFileSync(new URL('../app/backend/schema/51_agent_idea_source_parity.yql',import.meta.url),'utf8');
 const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
 assert.match(schema,/source_updated_at Timestamp\?/);assert.match(schema,/school_id DROP NOT NULL/);
 assert.match(schema,/benefit DROP NOT NULL/);assert.match(schema,/evidence_summary DROP NOT NULL/);
 assert.match(workflow,/integration-synthetic-agent-idea-import\.mjs/);
});

test('agent ideas resume committed chunks and reject duplicate IDs before writing',async()=>{
 const sources=Array.from({length:501},(_,i)=>idea(`00000000-0000-4000-8000-${(i+1).toString(16).padStart(12,'0')}`));
 const mapped=mapLegacyAgentIdeas(sources,{profiles,schools,reviewManifest:sources.map(row=>review(row))});
 assert.equal(mapped.ok,true);
 const state=new Set();let begins=0,failAt=2;
 const sql=async(strings,...values)=>{
   const query=strings.join('?');
   if(query.includes('SELECT id FROM fam_agent_ideas'))return [state.has(values[0])?[{id:values[0]}]:[]];
   if(query.includes('AS exact_school'))return [[{exact:true}]];
   if(query.includes('INSERT INTO fam_agent_ideas')){state.add(values[0]);return [[]];}
   throw Error('unexpected query');
 };
 sql.begin=async callback=>{
   if(++begins===failAt)throw Error('synthetic interruption');
   const before=new Set(state);
   try{return await callback(sql);}catch(error){state.clear();for(const id of before)state.add(id);throw error;}
 };
 const importer=createAgentIdeaYdbImporter(sql);
 const first=await importer.importBatch(mapped);
 assert.equal(first.ok,false);assert.equal(first.completed_rows,250);assert.equal(state.size,250);
 const replay=await importer.importBatch(mapped);
 assert.equal(replay.ok,true);assert.equal(replay.unchanged,250);assert.equal(replay.inserted,251);
 const before=begins;
 assert.equal((await importer.importBatch({...mapped,rows:[...mapped.rows,mapped.rows[0]]})).ok,false);
 assert.equal(begins,before);assert.equal(state.size,501);
});
