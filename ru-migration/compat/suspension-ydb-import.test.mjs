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

test('large restriction imports retain target groups and resume after an interrupted transaction',async()=>{
  const uid=i=>`bbbbbbbb-bbbb-4bbb-8bbb-${(i+1).toString(16).padStart(12,'0')}`;
  const sid=i=>`dddddddd-dddd-4ddd-8ddd-${(i+1).toString(16).padStart(12,'0')}`;
  const sourceRows=Array.from({length:501},(_,i)=>({...source(),id:sid(i),target_id:uid(i),
    issued_by:null,status:'expired',lifted_at:'2026-12-03T12:30:00Z'}));
  const linked=[{user_id:admin,school_id:'lyceum_3'},...sourceRows.map(row=>({user_id:row.target_id,school_id:'lyceum_3'}))];
  const mapped=mapLegacySuspensions(sourceRows,{profiles:linked,snapshotAt:'2026-12-03T13:00:00Z',
    auditReviewManifest:sourceRows.map(row=>({source_id:row.id,source_sha256:legacySuspensionAuditDigest(row),
      decision:'exclude',reason_code:'history_not_necessary',reviewed_by:admin,reviewed_at:'2026-12-03T13:00:00Z'}))});
  assert.equal(mapped.ok,true);
  let state=new Set(),transactions=0;
  const sql=()=>{throw Error('unexpected query');};
  sql.begin=async callback=>{
    if(++transactions===2)throw Error('interrupted');
    const working=new Set(state);
    const tx=async(strings,...values)=>{
      const q=strings.join('?');
      if(q.includes('review_time_valid'))return [[{school_id:'lyceum_3',role:'school_admin',active:true,review_time_valid:true}]];
      if(q.includes('SELECT school_id,role,active FROM fam_user_profiles'))return [[{school_id:'lyceum_3',role:'student',active:true}]];
      if(q.includes('INSERT INTO fam_account_suspensions')){working.add(values[2]);return [[]];}
      if(q.includes('SELECT suspension_id FROM fam_account_suspensions WHERE target_id'))
        return [working.has(values[1])?[{suspension_id:values[1]}]:[]];
      if(q.includes('SELECT school_id ='))return [[{exact_row:true}]];
      if(q.includes('FROM fam_account_suspensions')||q.includes('FROM fam_account_suspension_open'))return [[]];
      throw Error('unexpected synthetic query '+q);
    };
    const result=await callback(tx);state=working;return result;
  };
  const importer=createSuspensionYdbImporter(sql);
  const interrupted=await importer.importBatch(mapped);
  assert.equal(interrupted.ok,false);assert.equal(interrupted.completed_source_rows,500);
  assert.equal(state.size,500);
  const resumed=await importer.importBatch(mapped);
  assert.equal(resumed.ok,true,JSON.stringify(resumed));assert.equal(resumed.inserted,1);
  assert.equal(resumed.unchanged,500);assert.equal(resumed.audit_excluded,501);assert.equal(state.size,501);
});
