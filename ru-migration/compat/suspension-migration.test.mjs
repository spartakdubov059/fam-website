import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacySuspensions} from './suspension-migration.mjs';

const school='lyceum_3';
const user='edededed-eded-4ded-8ded-ededededed01';
const admin='edededed-eded-4ded-8ded-ededededed02';
const profiles=[{user_id:user,school_id:school},{user_id:admin,school_id:school}];
const snapshot='2026-12-03T13:00:00.000000Z';
const row=(overrides={})=>({id:'edededed-eded-4ded-8ded-ededededed11',school_id:school,target_id:user,
  issued_by:admin,target_role:'student',duration_hours:24,reason:'Synthetic reviewed reason',status:'active',
  expires_at:'2026-12-04T13:00:00.123456Z',lifted_at:null,lifted_by:null,lift_reason:null,
  created_at:'2026-12-03T12:00:00.654321Z',...overrides});

test('preserves active restriction and derives open lock using source-precision timestamps',()=>{
  const result=mapLegacySuspensions([row({issued_by:null})],{profiles,snapshotAt:snapshot});
  assert.equal(result.ok,true);assert.equal(result.live_import_authorized,false);
  assert.equal(result.rows[0].issued_by,null);assert.equal(result.rows[0].status,'active');
  assert.equal(result.open.length,1);assert.equal(result.open[0].target_id,user);
  const afterExpiry=mapLegacySuspensions([row({expires_at:'2026-12-03T12:59:59.999999Z'})],{profiles,snapshotAt:snapshot});
  assert.equal(afterExpiry.ok,true);assert.equal(afterExpiry.open.length,0);
});

test('preserves lifted and expired history including deleted actors and lift reason',()=>{
  const result=mapLegacySuspensions([
    row({id:'edededed-eded-4ded-8ded-ededededed12',issued_by:null,status:'lifted',lifted_at:'2026-12-03T12:30:00Z',
      lifted_by:null,lift_reason:'Synthetic lift reason'}),
    row({id:'edededed-eded-4ded-8ded-ededededed13',issued_by:null,status:'expired',lifted_at:'2026-12-03T12:30:00Z',
      lifted_by:null,lift_reason:null,expires_at:'2026-12-03T12:45:00Z'}),
  ],{profiles,snapshotAt:snapshot});
  assert.equal(result.ok,true);assert.equal(result.rows.length,2);assert.equal(result.open.length,0);
  assert.equal(result.rows[0].lift_reason,'Synthetic lift reason');
  assert.equal(result.rows.every(item=>item.issued_by===null),true);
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
  for(const [source,options,code] of cases)assert.equal(mapLegacySuspensions(source,options).code,code);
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
