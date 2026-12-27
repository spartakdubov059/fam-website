import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {createPostgresSchoolAdminAuditReader,exportLegacySchoolAdminAudit} from './school-admin-audit-source-export.mjs';
import {createSchoolAdminAuditYdbImporter} from './school-admin-audit-ydb-import.mjs';

const actor=randomUUID(),target=randomUUID();
const roleEvent='cccccccc-cccc-4ccc-8ccc-cccccccccccc',rejectEvent='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const rollbackEvent='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',school=`synthetic-admin-audit-${Date.now()}`;
const issuer=`https://${school}.invalid`,profiles=[{user_id:actor,school_id:school},{user_id:target,school_id:school}];
const source=[
  {id:roleEvent,school_id:school,actor_id:actor,target_id:target,action:'role_granted',details:{assigned_role:'council_member',requested_role:'Участник Ученического совета',request_id:'ffffffff-ffff-4fff-8fff-ffffffffffff'},created_at:'2026-11-20T10:00:00.123456Z'},
  {id:rejectEvent,school_id:school,actor_id:actor,target_id:target,action:'application_rejected',details:{assigned_role:null,requested_role:'Администратор',request_id:'99999999-9999-4999-8999-999999999999'},created_at:'2026-11-21T11:00:00.000001Z'},
];
// The SQL projection is verified separately against PostgreSQL. Feed the same
// read-only source adapter into the actual YDB import rehearsal.
const syntheticPool={async connect(){return {
  async query(statement,params=[]){
    if(statement.includes('FROM public.council_admin_audit'))return {rows:source.filter(row=>!params[0]||row.id>params[0]).slice(0,params[1])};
    if(statement.includes('FROM public.profiles'))return {rows:profiles.map(row=>({id:row.user_id,school_id:row.school_id})).sort((a,b)=>a.id.localeCompare(b.id))};
    return {rows:[]};
  },release(){}
};}};
const exported=await exportLegacySchoolAdminAudit({snapshotReader:createPostgresSchoolAdminAuditReader(syntheticPool),linkedProfiles:profiles,pageSize:1});
assert.equal(exported.ok,true,JSON.stringify(exported));
const mapped=exported.mapping;
const driver=new Driver('grpc://127.0.0.1:2136/local');let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${actor},${actor},${school},'school_admin',true);`;
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${target},${target},${school},'student',true);`;
  });
  const importer=createSchoolAdminAuditYdbImporter(sql);
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SCHOOL_ADMIN_AUDIT_BATCH_IMPORTED',inserted:2,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SCHOOL_ADMIN_AUDIT_BATCH_IMPORTED',inserted:0,unchanged:2,live_import_authorized:false});
  const stored=(await sql`SELECT event_id,school_id,actor_id,target_id,action,previous_role,assigned_role,request_id,
    created_at=CAST('2026-11-20T10:00:00.123456Z' AS Timestamp) AS exact_time FROM fam_school_admin_audit WHERE event_id=${roleEvent};`)[0];
  assert.deepEqual(stored,[{event_id:roleEvent,school_id:school,actor_id:actor,target_id:target,action:'role_granted',previous_role:'student',
    assigned_role:'council_member',request_id:'ffffffff-ffff-4fff-8fff-ffffffffffff',exact_time:true}]);
  assert.deepEqual((await sql`SELECT assigned_role,request_id FROM fam_school_admin_audit WHERE event_id=${rejectEvent};`)[0],
    [{assigned_role:null,request_id:'99999999-9999-4999-8999-999999999999'}]);
  const rollbackPlan={...mapped,rows:[{...mapped.rows[0],event_id:rollbackEvent}, {...mapped.rows[1],created_at:'2026-11-22T11:00:00.000001Z'}]};
  assert.equal((await importer.importBatch(rollbackPlan)).code,'SCHOOL_ADMIN_AUDIT_TARGET_CONFLICT');
  assert.equal((await sql`SELECT event_id FROM fam_school_admin_audit WHERE event_id=${rollbackEvent};`)[0].length,0,'earlier write must roll back');
  console.log('YDB_SYNTHETIC_SCHOOL_ADMIN_AUDIT_PASS: minimized actions, original IDs and timestamps, replay idempotency, conflict rollback; no role mutation');
}finally{
  if(connected)await sql.begin(async tx=>{
    await tx`DELETE FROM fam_school_admin_audit WHERE event_id IN (${roleEvent},${rejectEvent},${rollbackEvent});`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
