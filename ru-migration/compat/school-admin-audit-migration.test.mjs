import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacySchoolAdminAudit} from './school-admin-audit-migration.mjs';
import {createSchoolAdminAuditYdbImporter} from './school-admin-audit-ydb-import.mjs';

const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const school='synthetic-school-audit',event='cccccccc-cccc-4ccc-8ccc-cccccccccccc',request='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const sourceRow=()=>({id:event,school_id:school,actor_id:actor,target_id:target,action:'role_granted',
  details:{assigned_role:'council_member',requested_role:'Участник Ученического совета',request_id:request},created_at:'2026-11-20T10:00:00.123456Z'});
const profiles=[{user_id:actor,school_id:school},{user_id:target,school_id:school}];

test('school admin audit mapper keeps only allowlisted role facts and exact source identity/time',()=>{
  const mapped=mapLegacySchoolAdminAudit([sourceRow()],{profiles});
  assert.deepEqual(mapped,{ok:true,code:'SCHOOL_ADMIN_AUDIT_MAPPING_READY',live_import_authorized:false,rows:[{
    event_id:event,school_id:school,actor_id:actor,target_id:target,action:'role_granted',previous_role:'student',
    assigned_role:'council_member',request_id:request,created_at:'2026-11-20T10:00:00.123456Z'}]});
});

test('school admin audit maps revoked prior roles and rejection without role grant',()=>{
  const revoked=sourceRow();revoked.action='role_revoked';revoked.details={previous_role:'school_admin'};
  const rejected=sourceRow();rejected.id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';rejected.action='application_rejected';
  rejected.details={assigned_role:null,requested_role:'Администратор',request_id:request};
  const mapped=mapLegacySchoolAdminAudit([revoked,rejected],{profiles});
  assert.equal(mapped.ok,true);
  assert.equal(mapped.rows.find(row=>row.action==='role_revoked').previous_role,'school_admin');
  assert.equal(mapped.rows.find(row=>row.action==='application_rejected').previous_role,'student');
  assert.equal(mapped.rows.find(row=>row.action==='role_revoked').request_id,null);
  assert.equal(mapped.rows.find(row=>row.action==='application_rejected').request_id,request);
});

for(const [name,mutate,code] of [
  ['unknown action',row=>{row.action='role_changed';},'UNSUPPORTED_SCHOOL_ADMIN_AUDIT_ACTION'],
  ['free-form details',row=>{row.details.private_note='synthetic private note';},'INVALID_SCHOOL_ADMIN_AUDIT_DETAILS'],
  ['cross-school actor',row=>{row.school_id='synthetic-other-school';},'SCHOOL_ADMIN_AUDIT_PROFILE_LINK_REQUIRED'],
  ['missing actor',row=>{row.actor_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';},'SCHOOL_ADMIN_AUDIT_PROFILE_LINK_REQUIRED'],
  ['duplicate ID',(_row,rows)=>rows.push(sourceRow()),'DUPLICATE_SCHOOL_ADMIN_AUDIT_ID'],
  ['unexpected source field',row=>{row.email='synthetic@example.invalid';},'INVALID_SCHOOL_ADMIN_AUDIT_ROW'],
])test(`school admin audit mapper rejects ${name}`,()=>{
  const row=sourceRow(),rows=[row];mutate(row,rows);
  assert.equal(mapLegacySchoolAdminAudit(rows,{profiles}).code,code);
});

test('school admin audit importer is transactional, exact-replay idempotent and cannot grant roles',async()=>{
  const mapped=mapLegacySchoolAdminAudit([sourceRow()],{profiles}),state=new Map();
  const query=async(strings,...values)=>{
    const sql=strings.join('?');
    if(sql.includes('FROM fam_user_profiles'))return [[{school_id:school}]];
    if(sql.includes('FROM fam_school_admin_audit')&&sql.includes('SELECT event_id')){
      const current=state.get(values[0]);return current?[[{event_id:current.event_id}]]:[[]];
    }
    if(sql.includes('FROM fam_school_admin_audit')&&sql.includes('exact_school')){
      const current=state.get(values[10]);if(!current)return [[]];
      return [[{exact_school:current.school_id===values[0],exact_actor:current.actor_id===values[1],exact_target:current.target_id===values[2],
        exact_action:current.action===values[3],exact_role:current.previous_role===values[4],exact_created:current.created_at===values[5],
        exact_assigned:current.assigned_role===(values[6]?null:values[7]),exact_request:current.request_id===(values[8]?null:values[9])}]];
    }
    if(sql.includes('INSERT INTO fam_school_admin_audit')){
      state.set(values[0],{event_id:values[0],school_id:values[1],actor_id:values[2],target_id:values[3],action:values[4],previous_role:values[5],created_at:values[6],assigned_role:values[7]?null:values[8],request_id:values[9]?null:values[10]});return [[{}]];
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  query.begin=async fn=>{const before=new Map(state);try{return await fn(query);}catch(error){state.clear();for(const [k,v]of before)state.set(k,v);throw error;}};
  const importer=createSchoolAdminAuditYdbImporter(query);
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SCHOOL_ADMIN_AUDIT_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'SCHOOL_ADMIN_AUDIT_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
  const conflict={...mapped,rows:[{...mapped.rows[0],request_id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'}]};
  assert.equal((await importer.importBatch(conflict)).code,'SCHOOL_ADMIN_AUDIT_TARGET_CONFLICT');
  assert.equal(state.get(event).action,'role_granted');
});

test('source migration and CI rehearsal keep the audited actions scoped and synthetic',()=>{
  const source=readFileSync(new URL('../../supabase/migrations/20261108182135_council_role_permissions_and_audit.sql',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.match(source,/CREATE TABLE IF NOT EXISTS public\.council_admin_audit/);
  assert.match(source,/role_granted/);assert.match(source,/application_rejected/);assert.match(source,/role_revoked/);
  assert.match(workflow,/integration-synthetic-school-admin-audit\.mjs/);
});
