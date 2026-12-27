import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RU_MIGRATION_TABLES } from './synthetic-batch-migration.mjs';
import { RU_TABLE_MIGRATION_POLICY } from './fam-table-migration-policy.mjs';
import { IMPORTER_TARGETS, LINK_GATED_TARGETS, REVIEWED_ARCHIVE_TARGETS, classifyMigrationCoverage } from './migration-importer-inventory.mjs';

test('coverage classifies every target once and retains a disposition for each gap',()=>{
 const rows=classifyMigrationCoverage(RU_MIGRATION_TABLES,RU_TABLE_MIGRATION_POLICY);
 assert.equal(rows.length,42);
 assert.deepEqual(Object.fromEntries(['direct','derived','link_gated','reviewed_archive','no_writer'].map(status=>[
  status,rows.filter(row=>row.status===status).length,
 ])),{direct:24,derived:4,link_gated:1,reviewed_archive:1,no_writer:12});
 const history=rows.find(row=>row.table==='fam_agent_task_events');
 assert.equal(history.status,'reviewed_archive');
 assert.equal(history.archive_target,'fam_legacy_agent_event_archive');
 assert.equal(history.next_action,'require_row_review_before_minimized_archive');
 assert.deepEqual(REVIEWED_ARCHIVE_TARGETS[history.writer],{source:history.table,target:history.archive_target});
 assert.ok(rows.every(row=>row.disposition&&row.required_review));
 const profiles=rows.find(row=>row.table==='fam_user_profiles');
 assert.deepEqual({status:profiles.status,writer:profiles.writer,next_action:profiles.next_action},
  {status:'link_gated',writer:'legacy-account-link-ydb.mjs',next_action:'require_both_account_proofs_before_link'});
 const pending=rows.filter(row=>row.status==='no_writer');
 assert.deepEqual(Object.fromEntries([
  'review_then_import','resolve_before_import','create_fresh_target_state','create_fresh_target_proof',
 ].map(action=>[action,pending.filter(row=>row.next_action===action).length])),{
  review_then_import:0,resolve_before_import:2,create_fresh_target_state:8,create_fresh_target_proof:2,
 });
 assert.deepEqual(LINK_GATED_TARGETS,{'legacy-account-link-ydb.mjs':['fam_user_profiles']});
 assert.equal(rows.find(row=>row.table==='fam_site_error_counts').next_action,'create_fresh_target_state');
 assert.equal(Object.keys(IMPORTER_TARGETS).length,21);
});

test('archive classification cannot redirect an operational table or bypass review',()=>{
 const policy={fam_one:{disposition:'restart_controlled'}};
 assert.throws(()=>classifyMigrationCoverage(['fam_one'],policy,{}, {}, {'archive.mjs':{source:'fam_one',target:'fam_archive'}}),/invalid reviewed archive/);
 assert.throws(()=>classifyMigrationCoverage(['fam_one'],{fam_one:{disposition:'retain_reviewed'}},{}, {},
  {'archive.mjs':{source:'fam_one',target:'fam_one'}}),/invalid reviewed archive/);
});

test('reviewed archive route names an existing source and a separate YDB schema',()=>{
 const route=REVIEWED_ARCHIVE_TARGETS['legacy-agent-event-archive.mjs'];
 const module=readFileSync(new URL('./legacy-agent-event-archive.mjs',import.meta.url),'utf8');
 const schema=readFileSync(new URL('./legacy-agent-event-archive.yql',import.meta.url),'utf8');
 assert.match(module,new RegExp('FROM private\\.'+route.source+'\\b'));
 assert.match(schema,new RegExp('CREATE TABLE '+route.target+'\\s*\\('));
 assert.match(module,new RegExp('INSERT INTO '+route.target+'\\s*\\('));
});

test('coverage refuses writers outside the reviewed target catalog and duplicate ownership',()=>{
 assert.throws(()=>classifyMigrationCoverage(['fam_one'],{fam_one:{disposition:'retain_reviewed',required_review:'review'}},{'a.mjs':{direct:['fam_unknown']}}),/invalid direct writer classification/);
 assert.throws(()=>classifyMigrationCoverage(['fam_one'],{fam_one:{disposition:'retain_reviewed',required_review:'review'}},{
  'a.mjs':{direct:['fam_one']},'b.mjs':{direct:['fam_one']},
 }),/invalid direct writer classification/);
 assert.throws(()=>classifyMigrationCoverage(['fam_one'],{fam_one:{disposition:'retain_reviewed',required_review:'review'}},
  {'a.mjs':{direct:['fam_one']}},{'legacy.mjs':['fam_one']}),/invalid link-gated writer classification/);
});

test('coverage documentation matches the current writer classification',()=>{
 const rows=classifyMigrationCoverage(RU_MIGRATION_TABLES,RU_TABLE_MIGRATION_POLICY);
 const doc=readFileSync(new URL('../VALIDATION_2026-12-03_TABLE_IMPORT_COVERAGE.md',import.meta.url),'utf8');
 assert.match(doc,/24 прямые целевые таблицы в 21 модуле, 4 производные, 1 путь связывания профиля[^\n]*12 таблиц без writer-а/);
 const section=doc.split('**Нет отдельного batch writer-а переноса (12):**')[1]?.split('\n\n')[1]??'';
 assert.ok(section,'current no-writer section must be present');
 const documented=[...section.matchAll(/`(fam_[a-z0-9_]+)`/g)].map(([,name])=>name);
 const expected=rows.filter(row=>row.status==='no_writer').map(row=>row.table);
 assert.deepEqual(documented.sort(),expected.sort(),'documented no-writer tables must match generated coverage');
 assert.match(doc,/proof-gated путь `legacy-account-link-ydb\.mjs`/,'account linking must stay separate from batch writers and no-writer counts');
});
