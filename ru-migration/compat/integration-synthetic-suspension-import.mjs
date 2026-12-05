import assert from 'node:assert/strict';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {mapLegacySuspensions} from './suspension-migration.mjs';
import {createSuspensionYdbImporter} from './suspension-ydb-import.mjs';

const school='lyceum_3',issuer='https://synthetic.invalid';
const admin='edededed-eded-4ded-8ded-ededededed20';
const targetActive='edededed-eded-4ded-8ded-ededededed21';
const targetLifted='edededed-eded-4ded-8ded-ededededed22';
const targetExpired='edededed-eded-4ded-8ded-ededededed23';
const targetRollback='01010101-0101-4101-8101-010101010101';
const targetConflict='edededed-eded-4ded-8ded-ededededed24';
const activeId='edededed-eded-4ded-8ded-ededededed31';
const liftedId='edededed-eded-4ded-8ded-ededededed32';
const expiredId='edededed-eded-4ded-8ded-ededededed33';
const conflictingOpenId='edededed-eded-4ded-8ded-ededededed34';
const activeHistoryId='edededed-eded-4ded-8ded-ededededed30';
const snapshot='2026-12-03T13:00:00.123456Z';
const profiles=[admin,targetActive,targetLifted,targetExpired,targetRollback,targetConflict]
  .map((user_id,index)=>({user_id,school_id:school,active:user_id!==targetExpired,role:index===0?'school_admin':'student'}));
const source=(overrides={})=>({id:activeId,school_id:school,target_id:targetActive,issued_by:admin,target_role:'student',
  duration_hours:24,reason:'Synthetic restriction reason',status:'active',expires_at:'2026-12-04T13:00:00.123456Z',
  lifted_at:null,lifted_by:null,lift_reason:null,created_at:'2026-12-03T12:00:00.654321Z',...overrides});

async function main(){
 const driver=new Driver('grpc://127.0.0.1:2136/local');let seeded=false;
 try{
  await driver.ready();const client=query(driver);const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};sql.begin=client.begin.bind(client);
  const ids=[activeId,liftedId,expiredId,conflictingOpenId,activeHistoryId];
  for(const id of ids)if((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${id} LIMIT 1;`)[0].length)
    throw new Error('synthetic suspension fixture collision');
  for(const profile of profiles){
    if((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id=${profile.user_id} LIMIT 1;`)[0].length)
      throw new Error('synthetic suspension profile collision');
    if((await sql`SELECT target_id FROM fam_account_suspension_open WHERE target_id=${profile.user_id} LIMIT 1;`)[0].length)
      throw new Error('synthetic suspension open-lock fixture collision');
  }
  seeded=true;
  for(const profile of profiles)await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${profile.user_id},${profile.user_id},${profile.school_id},${profile.role},${profile.active});`;
  const rows=[
    source(),
    source({id:activeHistoryId,target_id:targetActive,issued_by:null,status:'lifted',lifted_at:'2026-12-03T11:30:00Z',
      lifted_by:null,lift_reason:'Synthetic prior lift'}),
    source({id:liftedId,target_id:targetLifted,issued_by:null,status:'lifted',lifted_at:'2026-12-03T12:30:00.123456Z',
      lifted_by:null,lift_reason:'Synthetic lift reason'}),
    source({id:expiredId,target_id:targetExpired,issued_by:null,status:'expired',expires_at:'2026-12-03T12:45:00Z',
      lifted_at:'2026-12-03T12:45:00Z',lifted_by:null,lift_reason:null}),
  ];
  const mapped=mapLegacySuspensions(rows,{profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot});
  assert.equal(mapped.ok,true,JSON.stringify(mapped));assert.equal(mapped.open.length,1);
  const importer=createSuspensionYdbImporter(sql,{onError(error){
    const chain=[];
    for(let current=error,depth=0;current&&depth<4;current=current.cause,depth++){
      chain.push(`${current?.name||'Error'}: ${String(current?.message||'unknown')}`);
      if(Array.isArray(current?.issues))chain.push(JSON.stringify(current.issues));
    }
    console.error('YDB_SYNTHETIC_SUSPENSION_IMPORT_ERROR:',chain.join(' <- ').slice(0,2400));
  }});
  const expected={ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted:4,unchanged:0,open_inserted:1,open_unchanged:0,live_import_authorized:false};
  assert.deepEqual(await importer.importBatch(mapped),expected);
  assert.deepEqual(await importer.importBatch(mapped),{...expected,inserted:0,unchanged:4,open_inserted:0,open_unchanged:1});
  // Nullable fields must be compared exactly, not against their placeholder values.
  await sql`UPDATE fam_account_suspensions SET lift_reason = CAST('' AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_TARGET_CONFLICT','empty target lift_reason must not match source NULL');
  assert.equal((await sql`SELECT lift_reason FROM fam_account_suspensions WHERE target_id=${targetActive} AND suspension_id=${activeId};`)[0][0].lift_reason,'','conflict must not overwrite stored data');
  await sql`UPDATE fam_account_suspensions SET lift_reason = CAST(NULL AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  assert.deepEqual(await importer.importBatch(mapped),{...expected,inserted:0,unchanged:4,open_inserted:0,open_unchanged:1});
  const alteredNullPlan={...mapped,rows:mapped.rows.map(row=>row.suspension_id===activeId?{...row,lift_reason:''}:row)};
  assert.equal((await importer.importBatch(alteredNullPlan)).code,'SUSPENSION_TARGET_CONFLICT','source empty string must not match target NULL');
  const duplicateSourcePlan={...mapped,rows:[...mapped.rows,{...mapped.rows[0],target_id:targetConflict}]};
  assert.equal((await importer.importBatch(duplicateSourcePlan)).code,'DUPLICATE_SUSPENSION_IMPORT_ROW','duplicate source UUID is refused before transaction');
  const active=(await sql`SELECT status,issued_by,lift_reason FROM fam_account_suspensions WHERE suspension_id=${activeId};`)[0][0];
  assert.deepEqual(active,{status:'active',issued_by:admin,lift_reason:null});
  const lifted=(await sql`SELECT status,issued_by,lifted_by,lift_reason FROM fam_account_suspensions WHERE suspension_id=${liftedId};`)[0][0];
  assert.deepEqual(lifted,{status:'lifted',issued_by:null,lifted_by:null,lift_reason:'Synthetic lift reason'});
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspension_open WHERE target_id=${targetActive};`)[0][0].suspension_id,activeId);
  assert.equal((await sql`SELECT target_id FROM fam_account_suspension_open WHERE target_id=${targetLifted};`)[0].length,0);
  assert.equal((await sql`SELECT active FROM fam_user_profiles WHERE user_id=${targetExpired};`)[0][0].active,false,'restore must not reactivate an inactive account');
  assert.equal((await sql`SELECT event_id FROM fam_account_suspension_audit WHERE suspension_id IN (${activeId},${liftedId},${expiredId});`)[0].length,0,
    'no historical audit events are fabricated from current-state rows');

  const rollbackNew=source({id:'edededed-eded-4ded-8ded-ededededed35',target_id:targetRollback});
  const conflicting=source({id:expiredId,target_id:targetExpired,issued_by:null,status:'expired',expires_at:'2026-12-03T12:45:00Z',
    lifted_at:'2026-12-03T12:45:00Z',lifted_by:null,reason:'Synthetic altered conflict'});
  const rollbackPlan=mapLegacySuspensions([conflicting,rollbackNew],
    {profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot});
  const rolled=await importer.importBatch(rollbackPlan);assert.equal(rolled.code,'SUSPENSION_TARGET_CONFLICT');
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${rollbackNew.id};`)[0].length,0);

  const otherOpen='edededed-eded-4ded-8ded-ededededed36';
  await sql`INSERT INTO fam_account_suspension_open (target_id,school_id,suspension_id,created_at)
    VALUES (${targetConflict},${school},${otherOpen},CurrentUtcTimestamp());`;
  const openConflict=mapLegacySuspensions([source({id:conflictingOpenId,target_id:targetConflict})],
    {profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot});
  assert.equal((await importer.importBatch(openConflict)).code,'SUSPENSION_OPEN_TARGET_CONFLICT');
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${conflictingOpenId};`)[0].length,0);
  console.log('SYNTHETIC_SUSPENSION_YDB_IMPORT_PASS');
 }finally{
  try{if(seeded)await cleanup(driver,profiles.map(x=>x.user_id),[activeId,liftedId,expiredId,conflictingOpenId,activeHistoryId,'edededed-eded-4ded-8ded-ededededed35']);}
  finally{await driver.close();}
 }
}
async function cleanup(driver,users,ids){
 const client=query(driver),sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
 sql.begin=client.begin.bind(client);
 await sql.begin(async tx=>{
  for(const id of ids)await tx`DELETE FROM fam_account_suspension_open WHERE suspension_id=${id};`;
  for(const id of ids)await tx`DELETE FROM fam_account_suspensions WHERE suspension_id=${id};`;
  for(const user of users)await tx`DELETE FROM fam_account_suspension_open WHERE target_id=${user};`;
  for(const user of users)await tx`DELETE FROM fam_account_suspensions WHERE target_id=${user};`;
  for(const user of users)await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${user} AND user_id=${user};`;
 });
}
main().catch(error=>{console.error(error);process.exitCode=1;});
