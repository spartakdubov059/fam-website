import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacySuspensions} from './suspension-source-export.mjs';
import {legacySuspensionAuditDigest,mapLegacySuspensions} from './suspension-migration.mjs';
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
const unauthorizedReviewId='edededed-eded-4ded-8ded-ededededed37';
const snapshot='2026-12-03T13:00:00.123456Z';
const profiles=[admin,targetActive,targetLifted,targetExpired,targetRollback,targetConflict]
  .map((user_id,index)=>({user_id,school_id:school,active:user_id!==targetExpired,role:index===0?'school_admin':'student'}));
const source=(overrides={})=>({id:activeId,school_id:school,target_id:targetActive,issued_by:admin,target_role:'student',
  duration_hours:24,reason:'Synthetic restriction reason',status:'active',expires_at:'2026-12-04T13:00:00.123456Z',
  lifted_at:null,lifted_by:null,lift_reason:null,created_at:'2026-12-03T12:00:00.654321Z',...overrides});
const auditReviews=rows=>rows.map(row=>{
  const exclude=row.issued_by===null||(row.status==='lifted'&&row.lifted_by===null);
  return {source_id:row.id,source_sha256:legacySuspensionAuditDigest(row),decision:exclude?'exclude':'retain',
    reason_code:exclude?'actor_unavailable':null,reviewed_by:admin,reviewed_at:snapshot};
});

async function main(){
 const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT??'grpc://127.0.0.1:2136/local';
 if(!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint))throw Error('Loopback YDB required');
 const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});let seeded=false;
 try{
  await driver.ready();const client=query(driver);const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};sql.begin=client.begin.bind(client);
  const ids=[activeId,liftedId,expiredId,conflictingOpenId,activeHistoryId,unauthorizedReviewId];
  for(const id of ids)if((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${id} LIMIT 1;`)[0].length)
    throw new Error('synthetic suspension fixture collision');
  const plannedAuditIds=ids.flatMap(id=>[`legacy:${id}:issued`,`legacy:${id}:lifted`]);
  for(const eventId of plannedAuditIds)if((await sql`SELECT event_id FROM fam_account_suspension_audit WHERE event_id=${eventId} LIMIT 1;`)[0].length)
    throw new Error('synthetic suspension audit fixture collision');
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
    source({id:liftedId,target_id:targetLifted,status:'lifted',lifted_at:'2026-12-03T12:30:00.123456Z',
      lifted_by:admin,lift_reason:'Synthetic lift reason'}),
    source({id:expiredId,target_id:targetExpired,issued_by:null,status:'expired',expires_at:'2026-12-03T12:45:00Z',
      lifted_at:'2026-12-03T12:45:00Z',lifted_by:null,lift_reason:null}),
  ];
  const sourceProfiles=[...new Map(rows.flatMap(row=>[row.target_id,row.issued_by,row.lifted_by].filter(Boolean)
    .map(user_id=>[user_id,{id:user_id,school_id:row.school_id}]))).values()].sort((a,b)=>a.id.localeCompare(b.id));
  const snapshotDigest=createHash('sha256').update(JSON.stringify(['fam-ru-account-suspensions-snapshot-v1',[rows,sourceProfiles]])).digest('hex');
  const exported=await exportLegacySuspensions({snapshotReader:{readSnapshot:async()=>({ok:true,suspensions:rows,profiles:sourceProfiles,snapshotDigest})},
    linkedProfiles:sourceProfiles.map(({id:user_id,school_id})=>({source_user_id:user_id,user_id,issuer,subject:`synthetic-${user_id}`,school_id})),
    snapshotAt:snapshot,auditReviewManifest:auditReviews(rows)});
  const mapped=exported.mapping;assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.equal(mapped.ok,true,JSON.stringify(mapped));assert.equal(mapped.open.length,1);
  const importer=createSuspensionYdbImporter(sql,{onError(error){
    const chain=[];
    for(let current=error,depth=0;current&&depth<4;current=current.cause,depth++){
      chain.push(`${current?.name||'Error'}: ${String(current?.message||'unknown')}`);
      if(Array.isArray(current?.issues))chain.push(JSON.stringify(current.issues));
    }
    console.error('YDB_SYNTHETIC_SUSPENSION_IMPORT_ERROR:',chain.join(' <- ').slice(0,2400));
  }});
  const expected={ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted:4,unchanged:0,open_inserted:1,open_unchanged:0,
    audit_inserted:3,audit_unchanged:0,audit_reviewed:4,audit_excluded:2,audit_complete:false,live_import_authorized:false};
  // A stale or changed role must never restore an active restriction silently.
  await sql`UPDATE fam_user_profiles SET role='student' WHERE user_id=${admin};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_ACTIVE_AUTHORITY_REVIEW_REQUIRED');
  await sql`UPDATE fam_user_profiles SET role='school_admin' WHERE user_id=${admin};`;
  await sql`UPDATE fam_user_profiles SET role='council_member' WHERE user_id=${targetActive};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_ACTIVE_AUTHORITY_REVIEW_REQUIRED');
  await sql`UPDATE fam_user_profiles SET role='student' WHERE user_id=${targetActive};`;
  assert.deepEqual(await importer.importBatch(mapped),expected);
  assert.deepEqual(await importer.importBatch(mapped),{...expected,inserted:0,unchanged:4,open_inserted:0,open_unchanged:1,
    audit_inserted:0,audit_unchanged:3});
  // Exact replay must distinguish nullable source values from empty or sentinel target values.
  await sql`UPDATE fam_account_suspensions SET lifted_by = CAST('' AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_TARGET_CONFLICT','empty target lifted_by must not match source NULL');
  await sql`UPDATE fam_account_suspensions SET lifted_by = CAST(NULL AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  await sql`UPDATE fam_account_suspensions SET lifted_at = CAST('1970-01-01T00:00:00.000000Z' AS Timestamp?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_TARGET_CONFLICT','sentinel target lifted_at must not match source NULL');
  await sql`UPDATE fam_account_suspensions SET lifted_at = CAST(NULL AS Timestamp?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  await sql`UPDATE fam_account_suspensions SET lift_reason = CAST('' AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_TARGET_CONFLICT','empty target lift_reason must not match source NULL');
  await sql`UPDATE fam_account_suspensions SET lift_reason = CAST(NULL AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeId};`;
  const emptyReasonSource=source({lift_reason:''});
  const emptyReasonPlan=mapLegacySuspensions([emptyReasonSource],{
    profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot,
    auditReviewManifest:auditReviews([emptyReasonSource]),
  });
  assert.equal(emptyReasonPlan.ok,true,'valid source empty string must map with a bound review digest');
  assert.equal((await importer.importBatch(emptyReasonPlan)).code,'SUSPENSION_TARGET_CONFLICT','source empty lift_reason must not match target NULL');
  await sql`UPDATE fam_account_suspensions SET issued_by = CAST('' AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeHistoryId};`;
  assert.equal((await importer.importBatch(mapped)).code,'SUSPENSION_TARGET_CONFLICT','empty target issued_by must not match source NULL');
  await sql`UPDATE fam_account_suspensions SET issued_by = CAST(NULL AS Utf8?) WHERE target_id=${targetActive} AND suspension_id=${activeHistoryId};`;
  const active=(await sql`SELECT status,issued_by,lift_reason FROM fam_account_suspensions WHERE suspension_id=${activeId};`)[0][0];
  assert.deepEqual(active,{status:'active',issued_by:admin,lift_reason:null});
  const lifted=(await sql`SELECT status,issued_by,lifted_by,lift_reason FROM fam_account_suspensions WHERE suspension_id=${liftedId};`)[0][0];
  assert.deepEqual(lifted,{status:'lifted',issued_by:admin,lifted_by:admin,lift_reason:'Synthetic lift reason'});
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspension_open WHERE target_id=${targetActive};`)[0][0].suspension_id,activeId);
  assert.equal((await sql`SELECT target_id FROM fam_account_suspension_open WHERE target_id=${targetLifted};`)[0].length,0);
  assert.equal((await sql`SELECT active FROM fam_user_profiles WHERE user_id=${targetExpired};`)[0][0].active,false,'restore must not reactivate an inactive account');
  const importedAudit=(await sql`SELECT suspension_id,action,actor_id,
      created_at = CAST('2026-12-03T12:30:00.123456Z' AS Timestamp) AS exact_lift_time
    FROM fam_account_suspension_audit
    WHERE suspension_id IN (${activeId},${liftedId},${expiredId},${activeHistoryId}) ORDER BY event_id;`)[0];
  assert.equal(importedAudit.length,3,'only reviewed events represented by source actor/timestamp fields are reconstructed');
  assert.equal(importedAudit.filter(event=>event.suspension_id===activeId&&event.action==='issued').length,1);
  assert.equal(importedAudit.filter(event=>event.suspension_id===liftedId&&event.action==='issued').length,1);
  assert.equal(importedAudit.filter(event=>event.suspension_id===liftedId&&event.action==='lifted'
    &&event.actor_id===admin&&event.exact_lift_time===true).length,1);

  const unauthorizedSource=source({id:unauthorizedReviewId,target_id:targetRollback});
  const unauthorizedPlan=mapLegacySuspensions([unauthorizedSource],{
    profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot,
    auditReviewManifest:[{source_id:unauthorizedSource.id,source_sha256:legacySuspensionAuditDigest(unauthorizedSource),
      decision:'retain',reason_code:null,reviewed_by:targetActive,reviewed_at:snapshot}],
  });
  assert.equal(unauthorizedPlan.ok,true,'same-school reviewer identity passes offline scope mapping');
  assert.equal((await importer.importBatch(unauthorizedPlan)).code,'SUSPENSION_AUDIT_REVIEWER_NOT_AUTHORIZED');
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${unauthorizedReviewId};`)[0].length,0,
    'student review rolls back the suspension and derived audit together');
  assert.equal((await sql`SELECT target_id FROM fam_account_suspension_open WHERE target_id=${targetRollback};`)[0].length,0,
    'student review also rolls back the derived open restriction lock');
  assert.equal((await sql`SELECT event_id FROM fam_account_suspension_audit WHERE suspension_id=${unauthorizedReviewId};`)[0].length,0,
    'student review leaves no derived audit event behind');

  const rollbackNew=source({id:'edededed-eded-4ded-8ded-ededededed35',target_id:targetRollback});
  const conflicting=source({id:expiredId,target_id:targetExpired,issued_by:null,status:'expired',expires_at:'2026-12-03T12:45:00Z',
    lifted_at:'2026-12-03T12:45:00Z',lifted_by:null,reason:'Synthetic altered conflict'});
  const rollbackRows=[conflicting,rollbackNew];
  const rollbackPlan=mapLegacySuspensions(rollbackRows,
    {profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot,auditReviewManifest:auditReviews(rollbackRows)});
  const rolled=await importer.importBatch(rollbackPlan);assert.equal(rolled.code,'SUSPENSION_TARGET_CONFLICT');
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${rollbackNew.id};`)[0].length,0);
  assert.equal((await sql`SELECT event_id FROM fam_account_suspension_audit WHERE suspension_id=${rollbackNew.id};`)[0].length,0,
    'audit reconstruction rolls back with a conflicting suspension batch');

  const otherOpen='edededed-eded-4ded-8ded-ededededed36';
  await sql`INSERT INTO fam_account_suspension_open (target_id,school_id,suspension_id,created_at)
    VALUES (${targetConflict},${school},${otherOpen},CurrentUtcTimestamp());`;
  const openConflictRows=[source({id:conflictingOpenId,target_id:targetConflict})];
  const openConflict=mapLegacySuspensions(openConflictRows,
    {profiles:profiles.map(({user_id,school_id})=>({user_id,school_id})),snapshotAt:snapshot,auditReviewManifest:auditReviews(openConflictRows)});
  assert.equal((await importer.importBatch(openConflict)).code,'SUSPENSION_OPEN_TARGET_CONFLICT');
  assert.equal((await sql`SELECT suspension_id FROM fam_account_suspensions WHERE suspension_id=${conflictingOpenId};`)[0].length,0);
  console.log('SYNTHETIC_SUSPENSION_YDB_IMPORT_PASS');
 }finally{
  try{if(seeded)await cleanup(driver,profiles.map(x=>x.user_id),[activeId,liftedId,expiredId,conflictingOpenId,activeHistoryId,unauthorizedReviewId,'edededed-eded-4ded-8ded-ededededed35']);}
  finally{await driver.close();}
 }
}
async function cleanup(driver,users,ids){
 const client=query(driver),sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
 sql.begin=client.begin.bind(client);
 await sql.begin(async tx=>{
  for(const id of ids)await tx`DELETE FROM fam_account_suspension_open WHERE suspension_id=${id};`;
  for(const id of ids)await tx`DELETE FROM fam_account_suspension_audit WHERE suspension_id=${id};`;
  for(const id of ids)await tx`DELETE FROM fam_account_suspensions WHERE suspension_id=${id};`;
  for(const user of users)await tx`DELETE FROM fam_account_suspension_open WHERE target_id=${user};`;
  for(const user of users)await tx`DELETE FROM fam_account_suspensions WHERE target_id=${user};`;
  for(const user of users)await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${user} AND user_id=${user};`;
 });
}
main().catch(error=>{console.error(error);process.exitCode=1;});
