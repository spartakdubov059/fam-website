import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync,readFileSync } from 'node:fs';
import { RU_MIGRATION_TABLES } from './synthetic-batch-migration.mjs';
import { RU_TABLE_MIGRATION_POLICY, RU_SYSTEM_TABLE_POLICY, MIGRATION_DISPOSITIONS,reviewRuTableInventory } from './fam-table-migration-policy.mjs';
import { IMPORTER_TARGETS, classifyMigrationCoverage } from './migration-importer-inventory.mjs';
const root=new URL('../app/backend/schema/',import.meta.url);
const compat=new URL('./',import.meta.url);

test('mapper-backed YDB importer target inventory is explicit and matches code writes',()=>{
 const files=readdirSync(compat).filter(name=>name.endsWith('ydb-import.mjs')).sort();
 assert.deepEqual(files,Object.keys(IMPORTER_TARGETS).sort(),'new or removed importer requires an explicit inventory review');
 const direct=new Set(),derived=new Set();
 for(const [file,targets] of Object.entries(IMPORTER_TARGETS)){
  const source=readFileSync(new URL(file,compat),'utf8');
  for(const table of targets.direct){
   assert.match(source,new RegExp(`(?:INSERT|UPSERT)\\s+INTO\\s+${table}\\b`),`${file} must directly write ${table}`);
   assert.equal(direct.has(table),false,`${table} has duplicate direct writer classification`); direct.add(table);
  }
  for(const table of targets.derived){
   assert.match(source,new RegExp(`(?:INSERT|UPSERT|UPDATE)\\s+INTO\\s+${table}\\b`),`${file} must write derived table ${table}`);
   assert.equal(derived.has(table),false,`${table} has duplicate derived writer classification`); derived.add(table);
  }
  for(const table of targets.auxiliary){
   assert.ok(RU_MIGRATION_TABLES.includes(table),`${file} auxiliary table ${table} must be a classified target`);
   assert.match(source,new RegExp(`\\b${table}\\b`),`${file} must reference auxiliary table ${table}`);
  }
 }
 for(const table of direct)assert.equal(derived.has(table),false,`${table} cannot be both direct and derived`);
 assert.equal(direct.size,24);
 assert.equal(derived.size,4);
 assert.deepEqual([...direct].sort(),[
  'fam_account_deletion_requests','fam_account_suspensions','fam_agent_daily_reports','fam_event_registrations','fam_favorites','fam_feedbacks',
  'fam_agent_ideas','fam_avatar_reviews','fam_idea_images','fam_ideas','fam_listings','fam_messages','fam_notification_reads','fam_pending_media','fam_safety_incidents','fam_school_announcements',
  'fam_school_admin_audit','fam_school_poll_votes','fam_school_polls','fam_school_role_request_audit',
  'fam_school_role_requests','fam_schools','fam_submission_quotas','fam_agent_school_daily_reports',
].sort());
 assert.deepEqual([...derived].sort(),['fam_account_deletion_open','fam_account_suspension_audit','fam_account_suspension_open','fam_event_occupancy'].sort());
 assert.deepEqual([...new Set(Object.values(IMPORTER_TARGETS).flatMap(target=>target.auxiliary))].sort(),
  ['fam_account_suspensions','fam_avatar_reviews','fam_idea_images','fam_ideas','fam_listings','fam_pending_media','fam_user_profiles','fam_schools'].sort());
 assert.ok([...direct,...derived].every(table=>RU_MIGRATION_TABLES.includes(table)));
 const coverage=classifyMigrationCoverage(RU_MIGRATION_TABLES,RU_TABLE_MIGRATION_POLICY);
 assert.equal(coverage.filter(row=>row.status==='direct').length,24);
 assert.equal(coverage.filter(row=>row.status==='derived').length,4);
 assert.equal(coverage.filter(row=>row.status==='link_gated').length,1);
 assert.equal(coverage.filter(row=>row.status==='reviewed_archive').length,1);
 assert.equal(coverage.filter(row=>row.status==='no_writer').length,12);
 assert.equal(coverage.find(row=>row.table==='fam_user_profiles').writer,'legacy-account-link-ydb.mjs');
 assert.ok(coverage.every(row=>row.disposition&&row.required_review));
});

test('every actual YQL CREATE TABLE has a unique reviewed disposition; no missing or invented table',()=>{
 const tables=readdirSync(root).filter(f=>f.endsWith('.yql')).flatMap(f=>[...readFileSync(new URL(f,root),'utf8').replace(/^\s*--.*$/gm,'').matchAll(/\bCREATE\s+TABLE\s+(fam_[a-z0-9_]+)\s*\(/gi)].map(m=>m[1]));
 assert.equal(tables.length,46);
 const migrationTables=tables.filter(table=>RU_MIGRATION_TABLES.includes(table));
 const systemTables=tables.filter(table=>!RU_MIGRATION_TABLES.includes(table));
 assert.deepEqual([...migrationTables].sort(),[...RU_MIGRATION_TABLES].sort());
 assert.deepEqual(Object.keys(RU_TABLE_MIGRATION_POLICY).sort(),[...migrationTables].sort());
 assert.deepEqual(Object.keys(RU_SYSTEM_TABLE_POLICY).sort(),[...systemTables].sort());
 assert.equal(RU_SYSTEM_TABLE_POLICY.fam_auth_sessions.disposition,'reauthorize');
 assert.match(RU_SYSTEM_TABLE_POLICY.fam_school_bootstrap_seals.required_review,/never copy historical administrator grants/);
 const result=reviewRuTableInventory(migrationTables);
 assert.equal(result.ok,true);
 assert.equal(result.live_cutover_authorized,false);
 for(const row of [...result.tables,...Object.entries(RU_SYSTEM_TABLE_POLICY).map(([table,policy])=>({table,...policy}))]){
  assert.ok(MIGRATION_DISPOSITIONS.includes(row.disposition));assert.ok(row.required_review.length>30);
 }
});
test('unknown, duplicate and incomplete inventory fails closed',()=>{
 for(const input of [null,[],RU_MIGRATION_TABLES.slice(1),[...RU_MIGRATION_TABLES.slice(1),RU_MIGRATION_TABLES[1]],[...RU_MIGRATION_TABLES.slice(1),'fam_unknown']])assert.equal(reviewRuTableInventory(input).code,'TABLE_INVENTORY_UNCLASSIFIED');
});
test('authentication state, deletion intent, safety locks and derived indexes cannot be blindly copied or reset',()=>{
 const p=RU_TABLE_MIGRATION_POLICY;
 for(const name of ['fam_role_email_verifications','fam_step_up_email_challenges'])assert.equal(p[name].disposition,'reauthorize');
 for(const name of ['fam_user_profiles','fam_account_deletion_jobs','fam_account_deletion_requests','fam_account_suspensions','fam_initial_school_admin_bootstrap','fam_pending_media','fam_submission_quotas'])assert.equal(p[name].disposition,'reconcile');
 for(const name of ['fam_event_occupancy','fam_account_deletion_open','fam_account_suspension_open'])assert.equal(p[name].disposition,'derive');
 for(const name of ['fam_agent_tasks','fam_agent_inspector_signals','fam_agent_daily_digest_tasks','fam_site_error_digest_tasks'])assert.equal(p[name].disposition,'restart_controlled');
 assert.equal(p.fam_messages.disposition,'retain_reviewed');
 assert.equal(p.fam_pending_messages.disposition,'restart_controlled');
 for(const name of ['fam_profile_requests','fam_school_content_audit'])assert.equal(p[name].disposition,'restart_controlled');
 assert.match(p.fam_profile_requests.required_review,/no RU profile-onboarding request table/);
 assert.match(p.fam_school_content_audit.required_review,/no separate school content moderation audit table/);
 assert.match(p.fam_pending_messages.required_review,/no public\.pending_messages table/);
 assert.equal(p.fam_account_suspension_audit.disposition,'retain_reviewed');
 assert.match(p.fam_account_suspension_audit.required_review,/not legal approval/);
 assert.equal(p.fam_account_suspension_audit.disposition,'retain_reviewed');
 assert.match(p.fam_account_suspension_audit.required_review,/not legal approval/);
 assert.equal(reviewRuTableInventory(RU_MIGRATION_TABLES).live_cutover_authorized,false);
});
