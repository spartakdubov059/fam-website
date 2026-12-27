import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {legacyAgentIdeaReviewDigest} from './agent-idea-migration.mjs';
import {createPostgresAgentIdeaReader,exportLegacyAgentIdeas} from './agent-idea-source-export.mjs';
import {createAgentIdeaYdbImporter} from './agent-idea-ydb-import.mjs';

const school=`synthetic-agent-idea-${randomUUID()}`;
const reviewer=randomUUID(),pendingId=randomUUID(),excludedId=randomUUID();
const issuer='https://login.yandex.ru';
const pending={id:pendingId,school_id:null,report_date:null,agent_rule_key:null,title:'Синтетическое предложение',
  summary:'Синтетическое описание предложения для проверки импорта.',benefit:null,complexity:'small',risk:'low',
  evidence_kind:'hypothesis',evidence_summary:null,status:'pending',proposed_by:'fam_synthetic_agent',reviewed_by:null,
  reviewed_at:null,decision_note:null,created_at:'2026-11-20T10:00:00.123456Z',updated_at:'2026-11-21T11:00:00.654321Z'};
const second={...pending,id:randomUUID(),title:'Второе синтетическое предложение'};
const completed={...pending,id:excludedId,school_id:school,report_date:'2026-11-20',agent_rule_key:'legacy_rule',
  title:'Старое завершённое предложение',status:'completed',created_at:'2026-11-20T10:00:00Z',updated_at:'2026-11-20T10:00:00Z'};
const review=(row,decision='retain',reason_code=null)=>({source_id:row.id,source_sha256:legacyAgentIdeaReviewDigest(row),decision,reason_code});
const sourceRows=[pending,second,completed].sort((a,b)=>a.id.localeCompare(b.id));
const pool={async connect(){return {async query(sql,params=[]){
  if(sql.includes('FROM private.fam_agent_ideas'))return {rows:sourceRows.filter(r=>!params[0]||r.id>params[0]).slice(0,params[1])};
  if(sql.includes('FROM public.schools'))return {rows:[{id:school}]};
  return {rows:[]};
},release(){}};}};
const exported=await exportLegacyAgentIdeas({snapshotReader:createPostgresAgentIdeaReader(pool),linkedProfiles:[],pageSize:1,
  reviewManifest:[review(pending),review(second),review(completed,'exclude','legacy_operational_state')]});
assert.equal(exported.ok,true,JSON.stringify(exported));
const mapped=exported.mapping;
assert.equal(mapped.ok,true,JSON.stringify(mapped));

const driver=new Driver(`grpc://127.0.0.1:${process.env.FAM_RU_SYNTHETIC_YDB_PORT??2136}/local`,{'ydb.sdk.enable_discovery':false});let sql,connected=false,reserved=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  sql.begin=client.begin.bind(client);
  if((await sql`SELECT id FROM fam_agent_ideas WHERE id IN (${pendingId},${second.id},${excludedId}) LIMIT 1;`)[0].length)
    throw new Error('synthetic agent idea fixture collision; refusing to alter existing rows');
  if((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id=${reviewer} LIMIT 1;`)[0].length)
    throw new Error('synthetic agent idea profile collision; refusing to alter existing rows');
  reserved=true;
  const beforeTasks=(await sql`SELECT COUNT(*) AS count FROM fam_agent_tasks;`)[0][0].count;
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${randomUUID()},${reviewer},${school},'student',true);`;
  const importer=createAgentIdeaYdbImporter(sql,{batchSize:1});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'AGENT_IDEA_BATCH_IMPORTED',inserted:2,unchanged:0,excluded:1,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'AGENT_IDEA_BATCH_IMPORTED',inserted:0,unchanged:2,excluded:1,live_import_authorized:false});
  const exact=(await sql`SELECT school_id,report_date,agent_rule_key,benefit,evidence_summary,status,
    created_at=CAST(${pending.created_at} AS Timestamp) AS exact_created,
    source_updated_at=CAST(${pending.updated_at} AS Timestamp) AS exact_updated
    FROM fam_agent_ideas WHERE id=${pendingId};`)[0];
  assert.deepEqual(exact,[{school_id:null,report_date:null,agent_rule_key:null,benefit:null,evidence_summary:null,status:'pending',exact_created:true,exact_updated:true}]);
  assert.equal((await sql`SELECT id FROM fam_agent_ideas WHERE id=${excludedId} LIMIT 1;`)[0].length,0);
  assert.equal((await sql`SELECT COUNT(*) AS count FROM fam_agent_tasks;`)[0][0].count,beforeTasks,'idea import must not enqueue or resume tasks');
  const conflict={...mapped,rows:mapped.rows.map(row=>row.id===pendingId?{...row,title:'Изменённый синтетический текст'}:row)};
  assert.equal((await importer.importBatch(conflict)).code,'AGENT_IDEA_TARGET_CONFLICT');
  const preserved=(await sql`SELECT title FROM fam_agent_ideas WHERE id=${pendingId};`)[0];
  assert.deepEqual(preserved,[{title:pending.title}]);
  console.log('SYNTHETIC_AGENT_IDEA_YDB_IMPORT_PASS: reviewed fields/nulls preserved, retry safe, excluded history omitted, tasks unchanged');
}finally{
  if(connected&&reserved)await sql.begin(async tx=>{
    await tx`DELETE FROM fam_agent_ideas WHERE id IN (${pendingId},${second.id},${excludedId});`;
    await tx`DELETE FROM fam_user_profiles WHERE user_id=${reviewer};`;
  });
  await driver.close();
}
