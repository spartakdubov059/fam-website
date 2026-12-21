import test from 'node:test';
import assert from 'node:assert/strict';
import {makeSyntheticRestartVerification} from './synthetic-security-review-fixture.mjs';
import {MIGRATION_SOURCE_CATALOG,inspectMigrationSourceCatalog,exportCompleteMigrationSources} from './coordinated-migration-catalog.mjs';
import {createPostgresRestartSourceReader,reviewRestartSource} from './restart-source-disposition.mjs';
import {createLegacySourceAdapters,exportLegacyMigrationSources} from './legacy-source-adapters.mjs';

const names=[...MIGRATION_SOURCE_CATALOG.map(x=>x.table),'auth.users'];
function poolFor(names){
  return {async connect(){return {async query(sql){
    if(sql.startsWith('SELECT n.nspname'))return {rows:names.map(name=>{
      const [schema_name,table_name]=name.split('.');return {schema_name,table_name};})};
    return {rows:[]};
  },release(){}};}};
}
test('catalog rejects missing and unknown relations including auth dependency',async()=>{
  assert.equal((await inspectMigrationSourceCatalog(poolFor(names))).ok,true);
  const result=await inspectMigrationSourceCatalog(poolFor([...names.filter(n=>n!=='auth.users'),'public.unreviewed']));
  assert.deepEqual(result.missing,['auth.users']);assert.deepEqual(result.unexpected,['public.unreviewed']);
});
test('complete export requires every reviewed adapter and restart decision before connecting',async()=>{
  const pool={connect(){throw Error('must not connect');}};
  assert.equal((await exportCompleteMigrationSources({pool,adapters:{}})).code,'MIGRATION_ADAPTER_COVERAGE_REQUIRED');
  assert.equal(MIGRATION_SOURCE_CATALOG.filter(x=>x.state==='restart').length,3);
  assert.equal(new Set(names).size,names.length);
  const adapters=createLegacySourceAdapters();
  assert.deepEqual(Object.keys(adapters).sort(),[...new Set(MIGRATION_SOURCE_CATALOG.map(x=>x.job))].sort());
  const unavailable={async connect(){throw Error('source unavailable');}};
  assert.equal((await exportLegacyMigrationSources({pool:unavailable})).ok,false);
});
test('restart review binds the full source digest and never authorizes replay',async()=>{
  const table='private.fam_agent_tasks',digest='a'.repeat(64);
  const reader={async inspect(){return {ok:true,source_table:table,row_count:1,source_digest:digest,live_import_authorized:false};}};
  const decision={table,source_digest:digest,reviewed_by:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',disposition:'rebuild_without_replay'};
  const verification=makeSyntheticRestartVerification([decision],decision.reviewed_by);
  assert.equal((await reviewRestartSource({reader,table,decision})).code,'RESTART_REVIEW_UNVERIFIED');
  assert.equal((await reviewRestartSource({reader,table,decision,verification})).live_import_authorized,false);
  assert.equal((await reviewRestartSource({reader,table,decision,verification:{...verification,attestations:[]}})).code,'RESTART_REVIEW_UNVERIFIED');
  assert.equal((await reviewRestartSource({reader,table,decision,verification:{...verification,release_sha256:'b'.repeat(64)}})).code,'RESTART_REVIEW_UNVERIFIED');
  assert.equal((await reviewRestartSource({reader,table,decision:{...decision,reviewed_by:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},verification})).code,'RESTART_REVIEW_UNVERIFIED');
  assert.equal((await reviewRestartSource({reader,table,decision:{...decision,source_digest:'b'.repeat(64)},verification:makeSyntheticRestartVerification([{...decision,source_digest:'b'.repeat(64)}],decision.reviewed_by)})).code,'RESTART_SOURCE_CHANGED_OR_UNVERIFIED');
  assert.equal((await reviewRestartSource({reader,table,decision:{...decision,disposition:'replay'},verification})).code,'RESTART_REVIEW_REQUIRED');
  assert.equal((await createPostgresRestartSourceReader(poolFor(names)).inspect('public.users')).code,'UNSUPPORTED_RESTART_SOURCE');
});
