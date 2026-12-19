import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {legacySuspensionAuditDigest,mapLegacySuspensions} from './suspension-migration.mjs';

const school='lyceum_3';
const user='edededed-eded-4ded-8ded-ededededed01';
const admin='edededed-eded-4ded-8ded-ededededed02';
const profiles=[{user_id:user,school_id:school},{user_id:admin,school_id:school}];
const snapshot='2026-12-03T13:00:00.000000Z';
const row=(overrides={})=>({id:'edededed-eded-4ded-8ded-ededededed11',school_id:school,target_id:user,
  issued_by:admin,target_role:'student',duration_hours:24,reason:'Synthetic reviewed reason',status:'active',
  expires_at:'2026-12-04T13:00:00.123456Z',lifted_at:null,lifted_by:null,lift_reason:null,
  created_at:'2026-12-03T12:00:00.654321Z',...overrides});
const review=(sourceRows,excludeIds=[])=>sourceRows.map(source=>({source_id:source.id,
  source_sha256:legacySuspensionAuditDigest(source),decision:excludeIds.includes(source.id)?'exclude':'retain',
  reason_code:excludeIds.includes(source.id)?'actor_unavailable':null,reviewed_by:admin,reviewed_at:snapshot}));

test('empty source account suspension inventory produces an explicit empty no-op plan',()=>{
  const result=mapLegacySuspensions([],{profiles:[],snapshotAt:snapshot,auditReviewManifest:[]});
  assert.equal(result.ok,true);assert.equal(result.live_import_authorized,false);
  assert.deepEqual(result.rows,[]);assert.deepEqual(result.open,[]);assert.deepEqual(result.audit_events,[]);
});

test('preserves active restriction and derives open lock using source-precision timestamps',()=>{
  const source=row({issued_by:null}),result=mapLegacySuspensions([source],{profiles,snapshotAt:snapshot,auditReviewManifest:review([source],[source.id])});
  assert.equal(result.ok,true);assert.equal(result.live_import_authorized,false);
  assert.equal(result.rows[0].issued_by,null);assert.equal(result.rows[0].status,'active');
  assert.equal(result.open.length,1);assert.equal(result.open[0].target_id,user);
  const expired=row({expires_at:'2026-12-03T12:59:59.999999Z'});
  const afterExpiry=mapLegacySuspensions([expired],{profiles,snapshotAt:snapshot,auditReviewManifest:review([expired])});
  assert.equal(afterExpiry.ok,true);assert.equal(afterExpiry.open.length,0);
});

test('compares source offsets and UTC cutoffs as the same instant at microsecond precision',()=>{
  const atCutoff=row({expires_at:'2026-12-03T15:00:00.123456+02:00'});
  const sameInstant=mapLegacySuspensions([atCutoff],{profiles,snapshotAt:'2026-12-03T13:00:00.123456Z',auditReviewManifest:review([atCutoff])});
  assert.equal(sameInstant.ok,true);assert.equal(sameInstant.open.length,0,'equal instants are expired at the snapshot boundary');
  const oneMicroLater=row({id:'edededed-eded-4ded-8ded-ededededed17',expires_at:'2026-12-03T15:00:00.123457+02:00'});
  const activeAtCutoff=mapLegacySuspensions([oneMicroLater],{profiles,snapshotAt:'2026-12-03T13:00:00.123456Z',
    auditReviewManifest:review([oneMicroLater])});
  assert.equal(activeAtCutoff.ok,true);assert.equal(activeAtCutoff.open.length,1,'one microsecond after the snapshot remains active');
});

test('preserves lifted and expired history including deleted actors and lift reason',()=>{
  const sourceRows=[
    row({id:'edededed-eded-4ded-8ded-ededededed12',issued_by:null,status:'lifted',lifted_at:'2026-12-03T12:30:00Z',
      lifted_by:null,lift_reason:'Synthetic lift reason'}),
    row({id:'edededed-eded-4ded-8ded-ededededed13',issued_by:null,status:'expired',lifted_at:'2026-12-03T12:30:00Z',
      lifted_by:null,lift_reason:null,expires_at:'2026-12-03T12:45:00Z'}),
  ];
  const result=mapLegacySuspensions(sourceRows,{profiles,snapshotAt:snapshot,auditReviewManifest:review(sourceRows,sourceRows.map(x=>x.id))});
  assert.equal(result.ok,true);assert.equal(result.rows.length,2);assert.equal(result.open.length,0);
  assert.equal(result.rows[0].lift_reason,'Synthetic lift reason');
  assert.equal(result.rows.every(item=>item.issued_by===null),true);
  assert.equal(result.audit_events.length,0);assert.equal(result.audit_excluded.length,2);
});

test('reconstructs only source-proven issue and lift events after a per-row decision',()=>{
  const sourceRows=[
    row(),
    row({id:'edededed-eded-4ded-8ded-ededededed14',status:'lifted',lifted_at:'2026-12-03T12:40:00.123456Z',lifted_by:admin}),
    row({id:'edededed-eded-4ded-8ded-ededededed15',status:'expired',lifted_at:'2026-12-03T12:50:00Z',lifted_by:null}),
    row({id:'edededed-eded-4ded-8ded-ededededed16',status:'expired',lifted_at:'2026-12-03T12:55:00Z',lifted_by:null,lift_reason:'Synthetic expiry'}),
  ];
  const result=mapLegacySuspensions(sourceRows,{profiles,snapshotAt:snapshot,auditReviewManifest:review(sourceRows,[sourceRows[2].id])});
  assert.equal(result.ok,true);assert.equal(result.audit_events.length,4);assert.equal(result.audit_excluded.length,1);
  assert.deepEqual(result.audit_events.map(({suspension_id,action})=>[suspension_id,action]),[
    [sourceRows[0].id,'issued'],[sourceRows[1].id,'issued'],[sourceRows[1].id,'lifted'],[sourceRows[3].id,'issued'],
  ]);
  assert.ok(result.audit_events.every(event=>['issued','lifted'].includes(event.action)),
    'expiry state itself has no source actor event and must not be invented');
  assert.equal(result.audit_events.find(event=>event.action==='lifted').created_at,'2026-12-03T12:40:00.123456Z');
  assert.equal(result.audit_events.find(event=>event.action==='lifted').actor_id,admin);
});

test('fails closed on missing identity links, illegal transitions, duplicate active rows and unknown fields',()=>{
  const cases=[
    [[row()],{profiles:[],snapshotAt:snapshot},'INVALID_SUSPENSION_ROW'],
    [[row({issued_by:'edededed-eded-4ded-8ded-ededededed03'})],{profiles,snapshotAt:snapshot},'SUSPENSION_ACTOR_LINK_REQUIRED'],
    [[row(),row({id:'edededed-eded-4ded-8ded-ededededed12'})],{profiles,snapshotAt:snapshot},'DUPLICATE_ACTIVE_SUSPENSION'],
    [[row({status:'active',lifted_at:'2026-12-03T12:30:00Z'})],{profiles,snapshotAt:snapshot},'INVALID_SUSPENSION_ROW'],
    [[{...row(),extra:'no'}],{profiles,snapshotAt:snapshot},'INVALID_SUSPENSION_ROW'],
    [[row()],{profiles,snapshotAt:'not-a-timestamp'},'INVALID_SUSPENSION_SNAPSHOT_TIME'],
  ];
  for(const [source,options,code] of cases){
    const auditReviewManifest=source.map(item=>{
      let source_sha256='0'.repeat(64);try{source_sha256=legacySuspensionAuditDigest(item);}catch{}
      return {source_id:item.id,source_sha256,decision:'retain',reason_code:null,reviewed_by:admin,reviewed_at:snapshot};
    });
    assert.equal(mapLegacySuspensions(source,{...options,auditReviewManifest}).code,code);
  }
  const valid=row();
  assert.equal(mapLegacySuspensions([valid],{profiles,snapshotAt:snapshot}).code,'INVALID_SUSPENSION_ROWS');
  assert.equal(mapLegacySuspensions([valid],{profiles,snapshotAt:snapshot,auditReviewManifest:review([valid],[]).map(item=>({...item,source_sha256:'0'.repeat(64)}))}).code,
    'SUSPENSION_AUDIT_REVIEW_CONTENT_MISMATCH');
  assert.equal(mapLegacySuspensions([valid],{profiles,snapshotAt:snapshot,auditReviewManifest:review([valid]).map(item=>({...item,reviewed_by:'edededed-eded-4ded-8ded-ededededed99'}))}).code,
    'SUSPENSION_AUDIT_REVIEWER_SCOPE_MISMATCH');
  assert.equal(mapLegacySuspensions([valid],{profiles,snapshotAt:snapshot,auditReviewManifest:review([valid]).map(item=>({...item,reviewed_at:'2026-12-03T11:00:00Z'}))}).code,
    'INVALID_SUSPENSION_AUDIT_REVIEW_MANIFEST');
  const reviewedLater=review([valid]).map(item=>({...item,reviewed_at:'2026-12-05T12:00:00Z'}));
  assert.equal(mapLegacySuspensions([valid],{profiles,snapshotAt:snapshot,auditReviewManifest:reviewedLater}).ok,true,
    'human review may happen after the source snapshot was exported');
});

test('source-parity migration runs before the isolated YDB suspension rehearsal',()=>{
  const migration=readFileSync(new URL('../app/backend/schema/47_suspension_source_parity.yql',import.meta.url),'utf8');
  const source=readFileSync(new URL('../../supabase/migrations/20261108215655_add_temporary_account_suspensions.sql',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.match(source,/issued_by uuid REFERENCES/);assert.match(source,/lift_reason text/);
  assert.match(source,/status IN \('active','lifted','expired'\)/);
  assert.match(migration,/ALTER COLUMN issued_by DROP NOT NULL/);assert.match(migration,/ADD COLUMN lift_reason Utf8\?/);
  assert.ok(workflow.indexOf('47_suspension_source_parity.yql')<workflow.indexOf('integration-synthetic-suspension-import.mjs'));
});
