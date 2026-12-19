import test from 'node:test';
import assert from 'node:assert/strict';
import {legacySuspensionAuditDigest,mapLegacySuspensions} from './suspension-migration.mjs';
import {createSuspensionYdbImporter} from './suspension-ydb-import.mjs';

const user='edededed-eded-4ded-8ded-ededededed41',admin='edededed-eded-4ded-8ded-ededededed42';
const profiles=[{user_id:user,school_id:'lyceum_3'},{user_id:admin,school_id:'lyceum_3'}];
const source=()=>({id:'edededed-eded-4ded-8ded-ededededed43',school_id:'lyceum_3',target_id:user,
  issued_by:admin,target_role:'student',duration_hours:24,reason:'Synthetic restriction reason',status:'active',
  expires_at:'2026-12-04T13:00:00Z',lifted_at:null,lifted_by:null,lift_reason:null,created_at:'2026-12-03T12:00:00Z'});
const plan=()=>{
  const row=source();
  return mapLegacySuspensions([row],{profiles,snapshotAt:'2026-12-03T13:00:00Z',auditReviewManifest:[{
    source_id:row.id,source_sha256:legacySuspensionAuditDigest(row),decision:'retain',reason_code:null,reviewed_by:admin,reviewed_at:'2026-12-03T13:00:00Z',
  }]});
};

test('rejects malformed or tampered suspension plans before opening a transaction',async()=>{
  let begins=0;const sql=()=>{throw Error('unexpected query');};sql.begin=async()=>{begins++;throw Error('unexpected transaction');};
  const importer=createSuspensionYdbImporter(sql),valid=plan();
  assert.equal((await importer.importBatch({...valid,live_import_authorized:true})).code,'INVALID_SUSPENSION_IMPORT_PLAN');
  const base=plan(),altered={...base,open:base.open.map(row=>({...row,suspension_id:'edededed-eded-4ded-8ded-ededededed44'}))};
  assert.equal((await importer.importBatch(altered)).code,'SUSPENSION_OPEN_PLAN_MISMATCH');
  const tamperedAudit={...base,audit_events:base.audit_events.map(row=>({...row,actor_id:user}))};
  assert.equal((await importer.importBatch(tamperedAudit)).code,'INVALID_SUSPENSION_AUDIT_PLAN');
  assert.equal(begins,0);
});

test('empty suspension plan is a successful no-op without opening a YDB transaction',async()=>{
  let begins=0;const sql=()=>{throw Error('empty plan must not query target');};sql.begin=async()=>{begins++;throw Error('unexpected transaction');};
  const empty=mapLegacySuspensions([],{profiles:[],snapshotAt:'2026-12-03T13:00:00Z',auditReviewManifest:[]});
  assert.deepEqual(await createSuspensionYdbImporter(sql).importBatch(empty),{
    ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted:0,unchanged:0,open_inserted:0,open_unchanged:0,
    audit_inserted:0,audit_unchanged:0,audit_reviewed:0,audit_excluded:0,audit_complete:true,live_import_authorized:false,
  });
  assert.equal(begins,0);
});

test('does not import a restriction when its target profile link is missing',async()=>{
  const sql=()=>{throw Error('unexpected nontransactional query');};
  sql.begin=async callback=>callback(async strings=>{
    if(strings.join(' ').includes('FROM fam_user_profiles'))return [[]];
    throw Error('unexpected synthetic statement');
  });
  const result=await createSuspensionYdbImporter(sql).importBatch(plan());
  assert.equal(result.code,'SUSPENSION_TARGET_PROFILE_MISSING_OR_CONFLICT');
});
