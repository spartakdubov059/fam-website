import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresSchoolAdminAuditReader,exportLegacySchoolAdminAudit} from './school-admin-audit-source-export.mjs';

const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const school='synthetic-school',event='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const linkedProfiles=[{user_id:actor,school_id:school},{user_id:target,school_id:school}];
const row={id:event,school_id:school,actor_id:actor,target_id:target,action:'role_revoked',
  details:{previous_role:'school_admin'},created_at:'2026-11-20T10:00:00.123456Z'};
function fixture({drift=false}={}) {
  let round=0; const log=[];
  const pool={async connect(){return {async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN')){round++;return {rows:[]};}
    if(sql.includes('FROM public.council_admin_audit'))return {rows:params[0]?[]:[{...row,
      created_at:drift&&round>1?'2026-11-20T10:00:00.123457Z':row.created_at}]};
    if(sql.includes('FROM public.profiles'))return {rows:[{id:actor,school_id:school},{id:target,school_id:school}]};
    return {rows:[]};
  },release(){log.push('RELEASE');}};}};
  return {reader:createPostgresSchoolAdminAuditReader(pool),log};
}
test('audit export reads bounded snapshots and retains only linked role history',async()=>{
  const f=fixture(),result=await exportLegacySchoolAdminAudit({snapshotReader:f.reader,linkedProfiles,pageSize:1});
  assert.equal(result.ok,true);assert.equal(result.mapping.rows[0].previous_role,'school_admin');
  assert.equal(result.live_import_authorized,false);
  assert.equal(f.log.filter(sql=>sql==='COMMIT').length,2);
});
test('audit export rejects source drift and unlinked or cross-school identities',async()=>{
  assert.equal((await exportLegacySchoolAdminAudit({snapshotReader:fixture({drift:true}).reader,linkedProfiles})).code,'SCHOOL_ADMIN_AUDIT_SOURCE_CHANGED');
  assert.equal((await exportLegacySchoolAdminAudit({snapshotReader:fixture().reader,linkedProfiles:[]})).code,'SCHOOL_ADMIN_AUDIT_PROFILE_LINK_REQUIRED');
  assert.equal((await exportLegacySchoolAdminAudit({snapshotReader:fixture().reader,linkedProfiles:[{user_id:actor,school_id:'other'}]})).code,'SCHOOL_ADMIN_AUDIT_LINKED_PROFILES_INVALID');
});
