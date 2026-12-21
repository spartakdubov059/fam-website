import assert from 'node:assert/strict';
import {randomUUID,randomInt} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {createPostgresSafetyIncidentReader,exportLegacySafetyIncidents,safetyIncidentReviewDigest} from './safety-incident-source-export.mjs';
import {createSafetyIncidentYdbImporter} from './safety-incident-ydb-import.mjs';

const actor=randomUUID(),target=randomUUID(),reviewer=randomUUID(),incident=randomUUID();
const school=`synthetic-safety-${randomUUID()}`,issuer='https://login.yandex.ru';
const created='2026-11-20T10:00:00.123456Z',reviewed='2026-11-20T11:00:00.654321Z';
const row={id:incident,school_id:school,pair_fingerprint:'a'.repeat(64),source_kind:'message',category:'targeted_harassment',severity:'medium',
 created_at:created,reviewed_at:reviewed,reviewed_by:reviewer,actor_id:actor,target_id:target,source_origin:'fam.example.invalid',evidence_excerpt:'Synthetic sanitized moderation excerpt'};
const profiles=[actor,target,reviewer].map(user_id=>({user_id,school_id:school}));
const pool={async connect(){return {async query(sql,params=[]){
 if(sql.includes('FROM public.fam_safety_incidents'))return {rows:params[0]?[]:[row]};
 if(sql.includes('FROM public.profiles'))return {rows:profiles.map(p=>({id:p.user_id,school_id:p.school_id})).sort((a,b)=>a.id.localeCompare(b.id))};
 return {rows:[]};
},release(){}};}};
const exported=await exportLegacySafetyIncidents({snapshotReader:createPostgresSafetyIncidentReader(pool),linkedProfiles:profiles,
 decisions:[{id:incident,sha256:safetyIncidentReviewDigest(row),decision:'retain_minimized'}],nowMs:Date.parse('2026-12-16T00:00:00Z')});
assert.equal(exported.ok,true,JSON.stringify(exported));
const mapped=exported.mapping;
const driver=new Driver('grpc://127.0.0.1:2136/local');let sql,connected=false,reserved=false;
try{
 await driver.ready();connected=true;
 const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};sql.begin=client.begin.bind(client);
 const collision=(await sql`SELECT incident_id FROM fam_safety_incidents WHERE school_id=${school} AND pair_fingerprint=${row.pair_fingerprint}
  AND source_kind=${row.source_kind} AND category=${row.category} AND incident_id=${incident} LIMIT 1;`)[0];
 if(collision.length)throw new Error('synthetic safety incident fixture collision; refusing to alter existing rows');
 for(const userId of [actor,target,reviewer]){
  const found=(await sql`SELECT user_id FROM fam_user_profiles WHERE user_id=${userId} LIMIT 1;`)[0];
  if(found.length)throw new Error('synthetic safety profile fixture collision; refusing to alter existing rows');
 }
 reserved=true;
 await sql.begin(async tx=>{
  for(const [index,userId] of [actor,target,reviewer].entries())await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${String(randomInt(100000000,999999999))+String(index)},${userId},${school},'student',true);`;
 });
 const importer=createSafetyIncidentYdbImporter(sql);
 assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
 assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
 const exact=(await sql`SELECT school_id,pair_fingerprint,source_kind,category,severity,reviewed_by,actor_id,target_id,source_origin,evidence_excerpt,
   created_at=CAST(${created} AS Timestamp) AS exact_created,reviewed_at=CAST(${reviewed} AS Timestamp) AS exact_reviewed
   FROM fam_safety_incidents WHERE school_id=${school} AND incident_id=${incident};`)[0];
 assert.equal(exact.length,1);
 assert.deepEqual(exact[0],{school_id:school,pair_fingerprint:row.pair_fingerprint,source_kind:row.source_kind,category:row.category,severity:row.severity,
  reviewed_by:reviewer,actor_id:actor,target_id:target,source_origin:row.source_origin,evidence_excerpt:row.evidence_excerpt,exact_created:true,exact_reviewed:true});
 const conflict={...mapped,rows:[{...mapped.rows[0],severity:'high'}]};
 assert.equal((await importer.importBatch(conflict)).code,'SAFETY_INCIDENT_TARGET_CONFLICT');
 const remains=(await sql`SELECT severity FROM fam_safety_incidents WHERE school_id=${school} AND incident_id=${incident};`)[0];
 assert.deepEqual(remains,[{severity:'medium'}]);
 console.log('YDB_SYNTHETIC_SAFETY_INCIDENT_IMPORT_PASS: minimized row preserved, exact replay accepted, conflict refused');
}finally{
 if(connected&&reserved)await sql.begin(async tx=>{
  await tx`DELETE FROM fam_safety_incidents WHERE school_id=${school} AND incident_id=${incident};`;
  await tx`DELETE FROM fam_user_profiles WHERE school_id=${school};`;
 });
 await driver.close();
}
