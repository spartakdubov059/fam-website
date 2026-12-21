import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacySafetyIncidents} from './safety-incident-migration.mjs';
import {createSafetyIncidentYdbImporter} from './safety-incident-ydb-import.mjs';

const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const reviewer='cccccccc-cccc-4ccc-8ccc-cccccccccccc',other='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const school='synthetic-school-safety',id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const profiles=[actor,target,reviewer].map(user_id=>({user_id,school_id:school}));
const source=()=>({id,school_id:school,pair_fingerprint:'a'.repeat(64),source_kind:'message',category:'targeted_harassment',severity:'medium',
 created_at:'2026-11-20T10:00:00.123456Z',reviewed_at:'2026-11-20T11:00:00.000001Z',reviewed_by:reviewer,actor_id:actor,target_id:target,
 source_origin:'fam.example.invalid',evidence_excerpt:'Тестовый фрагмент без контактов'});

test('safety mapper preserves minimized incident fields without raw message content',()=>{
 const row=source(),mapped=mapLegacySafetyIncidents([row],{profiles});
 assert.deepEqual(mapped,{ok:true,code:'SAFETY_INCIDENT_MAPPING_READY',live_import_authorized:false,rows:[{
  school_id:school,pair_fingerprint:'a'.repeat(64),source_kind:'message',category:'targeted_harassment',incident_id:id,severity:'medium',
  created_at:row.created_at,reviewed_at:row.reviewed_at,reviewed_by:reviewer,actor_id:actor,target_id:target,source_origin:row.source_origin,evidence_excerpt:row.evidence_excerpt}]});
 assert.equal(JSON.stringify(mapped).includes('raw_message'),false);
});

for(const [name,mutate,code] of [
 ['unknown category',row=>{row.category='free_text_from_student';},'INVALID_SAFETY_INCIDENT_ROW'],
 ['contact excerpt',row=>{row.evidence_excerpt='Напиши test@example.invalid';},'INVALID_SAFETY_INCIDENT_ROW'],
 ['unredacted link',row=>{row.evidence_excerpt='https://example.invalid/path';},'INVALID_SAFETY_INCIDENT_ROW'],
 ['image excerpt',row=>{row.source_kind='image';row.category='unsafe_image';},'INVALID_SAFETY_INCIDENT_ROW'],
 ['cross-school actor',row=>{row.school_id='synthetic-other-school';},'SAFETY_INCIDENT_PROFILE_LINK_REQUIRED'],
 ['missing reviewer',row=>{row.reviewed_by=other;},'SAFETY_INCIDENT_PROFILE_LINK_REQUIRED'],
 ['unexpected source field',row=>{row.message_body='synthetic raw content';},'INVALID_SAFETY_INCIDENT_ROW'],
 ['duplicate ID',(_row,rows)=>rows.push(source()),'DUPLICATE_SAFETY_INCIDENT_ID'],
])test(`safety mapper rejects ${name}`,()=>{const row=source(),rows=[row];mutate(row,rows);assert.equal(mapLegacySafetyIncidents(rows,{profiles}).code,code);});

test('safety target importer inserts, exact-replays and refuses conflicts without modifying rows',async()=>{
 const mapped=mapLegacySafetyIncidents([source()],{profiles}),state=new Map();
 const query=async(strings,...values)=>{
  const sql=strings.join('?');
  if(sql.includes('FROM fam_user_profiles'))return [[{school_id:school}]];
  if(sql.includes('FROM fam_safety_incidents')&&sql.includes('SELECT incident_id')){
   const key=JSON.stringify(values.slice(0,5));const value=state.get(key);return value?[[{incident_id:value.incident_id}]]:[[]];
  }
  if(sql.includes('exact_severity')){
   const key=JSON.stringify(values.slice(14,19)),current=state.get(key);if(!current)return [[]];
   // Preserve the typed nullable-comparison parameter order used by YDB.
   return [[{exact_severity:current.severity===values[0],exact_created:current.created_at===values[1],exact_reviewed:current.reviewed_at===null?values[2]===true:current.reviewed_at===values[3],
    exact_reviewer:current.reviewed_by===null?values[4]===true:current.reviewed_by===values[5],exact_actor:current.actor_id===null?values[6]===true:current.actor_id===values[7],
    exact_target:current.target_id===null?values[8]===true:current.target_id===values[9],exact_origin:current.source_origin===null?values[10]===true:current.source_origin===values[11],
    exact_excerpt:current.evidence_excerpt===null?values[12]===true:current.evidence_excerpt===values[13]}]];
  }
  if(sql.includes('INSERT INTO fam_safety_incidents')){
   const row={school_id:values[0],pair_fingerprint:values[1],source_kind:values[2],category:values[3],incident_id:values[4],severity:values[5],
    created_at:values[6],reviewed_at:values[7]?null:values[8],reviewed_by:values[9]?null:values[10],actor_id:values[11]?null:values[12],
    target_id:values[13]?null:values[14],source_origin:values[15]?null:values[16],evidence_excerpt:values[17]?null:values[18]};
   state.set(JSON.stringify(values.slice(0,5)),row);return [[{}]];
  }
  throw new Error(`unexpected query: ${sql}`);
 };
 query.begin=async fn=>{const before=new Map(state);try{return await fn(query);}catch(error){state.clear();for(const [k,v]of before)state.set(k,v);throw error;}};
 const importer=createSafetyIncidentYdbImporter(query);
 assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
 assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
 const changed={...mapped,rows:[{...mapped.rows[0],severity:'high'}]};
 assert.equal((await importer.importBatch(changed)).code,'SAFETY_INCIDENT_TARGET_CONFLICT');
 assert.equal(state.values().next().value.severity,'medium');
 assert.deepEqual(await importer.importBatch({...mapped,rows:[]}),{ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted:0,unchanged:0,live_import_authorized:false});
});

test('source table, minimized YDB schema, migration policy and disposable CI rehearsal stay connected',()=>{
 const source=readFileSync(new URL('../../supabase/migrations/20261112060000_enrich_fam_safety_incidents_with_actor_and_evidence.sql',import.meta.url),'utf8');
 const schema=readFileSync(new URL('../app/backend/schema/17_safety_incidents.yql',import.meta.url),'utf8');
 const ttl=readFileSync(new URL('../app/backend/schema/31_safety_incident_ttl.yql',import.meta.url),'utf8');
 const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
 const importer=readFileSync(new URL('./safety-incident-ydb-import.mjs',import.meta.url),'utf8');
 assert.match(source,/evidence_excerpt text/);assert.match(source,/char_length\(evidence_excerpt\) <= 260/);
 assert.match(source,/source_origin.*char_length\(source_origin\) between 1 and 120/s);
 for(const field of ['school_id','pair_fingerprint','source_kind','category','incident_id','severity','created_at','reviewed_at','reviewed_by','actor_id','target_id','source_origin','evidence_excerpt'])assert.ok(schema.includes(field));
 assert.match(ttl,/Interval\("P90D"\) ON created_at/);assert.ok(workflow.includes('integration-synthetic-safety-incident-import.mjs'));
 assert.doesNotMatch(importer,/supabase|postgres|createClient/i);
});
