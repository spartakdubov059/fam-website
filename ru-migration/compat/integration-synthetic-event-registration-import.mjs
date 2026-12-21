import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { exportLegacyEventRegistrations } from './event-registration-source-export.mjs';
import { createEventRegistrationYdbImporter } from './event-registration-ydb-import.mjs';
import {importSyntheticEventRegistrations,rollbackSyntheticEventRegistrations,syntheticEventRollbackDigest}
  from './synthetic-event-registration-rollback.mjs';
import {importSyntheticEventBatches,rollbackSyntheticEventBatches} from './synthetic-event-batches.mjs';
import {createLinkedEventRegistrationImporter,linkedEventBatchRunId} from './linked-event-registration-import.mjs';

// Disposable-YDB rehearsal only. All identities and event rows are generated here.
const eventId=randomUUID(),ownerId=randomUUID(),firstUserId=randomUUID(),secondUserId=randomUUID(),cancelledUserId=randomUUID();
const firstSourceId=randomUUID(),secondSourceId=randomUUID(),cancelledSourceId=randomUUID();
const schoolId=`synthetic-registration-${randomUUID()}`,issuer=`https://synthetic-registration-${randomUUID()}.invalid`;
const timestamp='2026-11-20T10:00:00.123456Z';
const sourceRows=[
  {id:firstSourceId,event_id:eventId,user_id:firstUserId,status:'pending',created_at:null},
  {id:secondSourceId,event_id:eventId,user_id:secondUserId,status:'pending',created_at:timestamp},
  {id:cancelledSourceId,event_id:eventId,user_id:cancelledUserId,status:'cancelled',created_at:timestamp},
];
const sourceEvents=[{id:eventId,user_id:ownerId,school_id:schoolId,is_event:true,event_type:'request',max_seats:0}];
const sourceProfiles=[ownerId,firstUserId,secondUserId,cancelledUserId].map(id=>({id,school_id:schoolId}));
const sourceOccupancy=[{event_id:eventId,taken:2}];
const snapshotValue=[sourceRows,sourceEvents,sourceProfiles,sourceOccupancy];
const snapshot={ok:true,registrations:sourceRows,events:sourceEvents,profiles:sourceProfiles,occupancy:sourceOccupancy,
  snapshotDigest:createHash('sha256').update(JSON.stringify(['fam-ru-event-registration-source-v1',snapshotValue])).digest('hex')};
const exported=await exportLegacyEventRegistrations({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}}});
assert.equal(exported.ok,true,JSON.stringify(exported));
assert.equal(exported.live_import_authorized,false);
const mapped=exported.mapping,occupancy=exported.occupancy;
const secondEvent=randomUUID(),emptyEvent=randomUUID();
const largeEvent=randomUUID(),largeUsers=Array.from({length:501},()=>randomUUID());
const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT||'grpc://127.0.0.1:2136/local';
if(!/^grpc:\/\/127\.0\.0\.1:\d{4,5}\/local$/.test(endpoint))throw Error('loopback_required');
const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    for(const userId of [ownerId,firstUserId,secondUserId,cancelledUserId]){
      await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
        VALUES (${issuer},${userId},${userId},${schoolId},'student',true);`;
    }
    await tx`INSERT INTO fam_listings
      (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
      VALUES (${eventId},${ownerId},${schoolId},'synthetic event','synthetic event description','Мероприятия','0',true,'','',
        'request',Unwrap(CAST(0 AS Uint32)),'','none','active',Unwrap(CAST(${timestamp} AS Timestamp)));`;
  });
  const importer=createEventRegistrationYdbImporter(sql);
  // Simulate an interrupted earlier batch that already established occupancy.
  const firstBatch={...mapped,rows:mapped.rows.filter(row=>row.legacy_source_id===firstSourceId)};
  const firstOccupancy={...occupancy,rows:[{event_id:eventId,taken:1}]};
  assert.equal((await importer.importBatch(firstBatch,firstOccupancy)).inserted,1);
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId};`)[0],[{taken:1}]);
  const rollbackArgs={sql,runId:'synthetic-event-rollback-'+randomUUID(),registration:mapped,occupancy,
    expectedDigest:syntheticEventRollbackDigest(mapped,occupancy)};
  assert.equal((await importSyntheticEventRegistrations(rollbackArgs)).code,'SYNTHETIC_EVENT_SCOPE_IMPORTED');
  await sql`UPDATE fam_event_registrations SET status='cancelled'
    WHERE event_id=${eventId} AND user_id=${secondUserId};`;
  assert.equal((await rollbackSyntheticEventRegistrations(rollbackArgs)).code,'EVENT_ROLLBACK_TARGET_CHANGED');
  await sql`UPDATE fam_event_registrations SET status='pending'
    WHERE event_id=${eventId} AND user_id=${secondUserId};`;
  assert.equal((await rollbackSyntheticEventRegistrations({...rollbackArgs,beforeCommit:async()=>{throw Error('interrupted');}})).code,
    'SYNTHETIC_EVENT_ROLLBACK_ABORTED');
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId};`)[0],[{taken:2}]);
  assert.equal((await rollbackSyntheticEventRegistrations(rollbackArgs)).code,'SYNTHETIC_EVENT_SCOPE_ROLLED_BACK');
  assert.equal((await rollbackSyntheticEventRegistrations(rollbackArgs)).code,'SYNTHETIC_EVENT_SCOPE_ALREADY_ROLLED_BACK');
  assert.deepEqual((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${eventId};`)[0],[{user_id:firstUserId}]);
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId};`)[0],[{taken:1}]);
  assert.deepEqual(await importer.importBatch(mapped,occupancy),{
    ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted:2,unchanged:1,occupancy_rows_written:1,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped,occupancy),{
    ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted:0,unchanged:3,occupancy_rows_written:1,live_import_authorized:false});
  const restored=(await sql`SELECT user_id,status,created_at IS NULL AS timestamp_is_null,
      created_at=CAST(${timestamp} AS Timestamp) AS exact_timestamp,legacy_source_id
    FROM fam_event_registrations WHERE event_id=${eventId} ORDER BY user_id;`)[0];
  assert.equal(restored.length,3);
  const nullTimestamp=restored.find(row=>row.user_id===firstUserId);
  const exactTimestamp=restored.find(row=>row.user_id===secondUserId);
  assert.deepEqual({user_id:nullTimestamp.user_id,status:nullTimestamp.status,timestamp_is_null:nullTimestamp.timestamp_is_null,
    legacy_source_id:nullTimestamp.legacy_source_id},
    {user_id:firstUserId,status:'pending',timestamp_is_null:true,legacy_source_id:firstSourceId});
  assert.deepEqual({user_id:exactTimestamp.user_id,status:exactTimestamp.status,exact_timestamp:exactTimestamp.exact_timestamp,
    legacy_source_id:exactTimestamp.legacy_source_id},
    {user_id:secondUserId,status:'pending',exact_timestamp:true,legacy_source_id:secondSourceId});
  assert.deepEqual(restored.find(row=>row.user_id===cancelledUserId),{
    user_id:cancelledUserId,status:'cancelled',timestamp_is_null:false,exact_timestamp:true,legacy_source_id:cancelledSourceId,
  });
  const taken=(await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId};`)[0];
  assert.deepEqual(taken,[{taken:2}],'cancelled history does not consume an event seat');
  for(const id of [secondEvent,emptyEvent]){
    await sql`INSERT INTO fam_listings
      (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
      VALUES (${id},${ownerId},${schoolId},'synthetic event','synthetic description','Мероприятия','0',true,'','',
        'request',Unwrap(CAST(0 AS Uint32)),'','none','active',Unwrap(CAST(${timestamp} AS Timestamp)));`;
  }
  const combined={...mapped,rows:[...mapped.rows,{...mapped.rows[0],event_id:secondEvent,user_id:firstUserId,
    legacy_source_id:randomUUID(),status:'pending'}]};
  const counts={...occupancy,rows:[...occupancy.rows,{event_id:secondEvent,taken:1},{event_id:emptyEvent,taken:0}]};
  const batch={sql,runId:'synthetic-rollback-events-'+randomUUID(),registration:combined,occupancy:counts,
    expectedDigest:syntheticEventRollbackDigest(combined,counts),batchSize:1};
  let stopped=false;
  assert.equal((await importSyntheticEventBatches({...batch,async afterScope(){
    if(!stopped){stopped=true;throw Error('synthetic interruption');}
  }})).code,'EVENT_BATCH_IMPORT_INTERRUPTED');
  assert.equal((await importSyntheticEventBatches(batch)).code,'SYNTHETIC_EVENT_BATCHES_IMPORTED');
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${secondEvent};`)[0],[{taken:1}]);
  await sql`UPDATE fam_event_registrations SET status='cancelled' WHERE event_id=${secondEvent};`;
  assert.equal((await rollbackSyntheticEventBatches(batch)).code,'EVENT_ROLLBACK_TARGET_CHANGED');
  await sql`UPDATE fam_event_registrations SET status='pending' WHERE event_id=${secondEvent};`;
  let rollbackStopped=false;
  assert.equal((await rollbackSyntheticEventBatches({...batch,async afterScope(){
    if(!rollbackStopped){rollbackStopped=true;throw Error('synthetic rollback interruption');}
  }})).code,'EVENT_BATCH_ROLLBACK_INTERRUPTED');
  assert.equal((await rollbackSyntheticEventBatches(batch)).code,'SYNTHETIC_EVENT_BATCHES_ROLLED_BACK');
  assert.equal((await rollbackSyntheticEventBatches(batch)).code,'SYNTHETIC_EVENT_BATCHES_ALREADY_ROLLED_BACK');
  assert.equal((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${secondEvent};`)[0].length,0);
  assert.equal((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${emptyEvent};`)[0].length,0);
  assert.equal((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${eventId};`)[0].length,3);
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId};`)[0],[{taken:2}]);
  // A single event can have more than 100 historical registrations. Its
  // occupancy and all registrations must still share a guarded transaction.
  await sql.begin(async tx=>{
    for(const userId of largeUsers)await tx`INSERT INTO fam_user_profiles
      (issuer,subject,user_id,school_id,role,active) VALUES (${issuer},${userId},${userId},${schoolId},'student',true);`;
    await tx`INSERT INTO fam_listings
      (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
      VALUES (${largeEvent},${ownerId},${schoolId},'synthetic event','synthetic description','Мероприятия','0',true,'','',
        'request',Unwrap(CAST(0 AS Uint32)),'','none','active',Unwrap(CAST(${timestamp} AS Timestamp)));`;
  });
  const largeRegistration={...mapped,rows:largeUsers.map((user_id,index)=>({...mapped.rows[0],event_id:largeEvent,
    user_id,legacy_source_id:randomUUID(),status:index===0?'pending':'cancelled'}))};
  const largeOccupancy={...occupancy,rows:[{event_id:largeEvent,taken:1}]};
  const largeBatch={sql,runId:'synthetic-rollback-events-'+randomUUID(),registration:largeRegistration,
    occupancy:largeOccupancy,expectedDigest:syntheticEventRollbackDigest(largeRegistration,largeOccupancy)};
  let largeStopped=false;
  assert.equal((await importSyntheticEventBatches({...largeBatch,async afterScope(){
    if(!largeStopped){largeStopped=true;throw Error('interrupted');}
  }})).code,'EVENT_BATCH_IMPORT_INTERRUPTED');
  const largeImported=await importSyntheticEventBatches(largeBatch);
  assert.equal(largeImported.code,'SYNTHETIC_EVENT_BATCHES_IMPORTED');
  assert.equal(largeImported.chunks,2);
  assert.equal((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${largeEvent};`)[0].length,501);
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${largeEvent};`)[0],[{taken:1}]);
  assert.equal((await rollbackSyntheticEventBatches(largeBatch)).code,'SYNTHETIC_EVENT_BATCHES_ROLLED_BACK');
  assert.equal((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${largeEvent};`)[0].length,0);
  assert.equal((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${largeEvent};`)[0].length,0);
  const oversized={...largeRegistration,rows:largeRegistration.rows.map(row=>({...row,status:'pending'}))};
  const oversizedOccupancy={...largeOccupancy,rows:[{event_id:largeEvent,taken:501}]};
  const mixedRegistration={...oversized,rows:[...oversized.rows,{...mapped.rows[0],event_id:secondEvent,
    user_id:firstUserId,legacy_source_id:randomUUID(),status:'cancelled'}]};
  const mixedOccupancy={...oversizedOccupancy,rows:[...oversizedOccupancy.rows,{event_id:secondEvent,taken:0},
    {event_id:emptyEvent,taken:0}]};
  const activeBatch={...largeBatch,runId:'synthetic-rollback-events-'+randomUUID(),registration:mixedRegistration,
    occupancy:mixedOccupancy,expectedDigest:syntheticEventRollbackDigest(mixedRegistration,mixedOccupancy)};
  let activeStopped=false;
  assert.equal((await importSyntheticEventBatches({...activeBatch,async afterLargeBatch(){
    if(!activeStopped){activeStopped=true;throw Error('interrupted');}
  }})).code,'LARGE_EVENT_IMPORT_INTERRUPTED_OR_CHANGED');
  assert.equal((await importSyntheticEventBatches(activeBatch)).code,'SYNTHETIC_EVENT_BATCHES_IMPORTED');
  assert.deepEqual((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${largeEvent};`)[0],[{taken:501}]);
  await sql`UPDATE fam_listings SET event_type='open' WHERE id=${largeEvent};`;
  assert.equal((await rollbackSyntheticEventBatches(activeBatch)).code,'LARGE_EVENT_ROLLBACK_INTERRUPTED_OR_CHANGED');
  await sql`UPDATE fam_listings SET event_type='request' WHERE id=${largeEvent};`;
  const changedUser=(await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${largeEvent} LIMIT 1;`)[0][0].user_id;
  await sql`UPDATE fam_event_registrations SET status='cancelled' WHERE event_id=${largeEvent} AND user_id=${changedUser};`;
  assert.equal((await rollbackSyntheticEventBatches(activeBatch)).code,'LARGE_EVENT_ROLLBACK_INTERRUPTED_OR_CHANGED');
  await sql`UPDATE fam_event_registrations SET status='pending' WHERE event_id=${largeEvent} AND user_id=${changedUser};`;
  let activeRollbackStopped=false;
  assert.equal((await rollbackSyntheticEventBatches({...activeBatch,async afterLargeBatch(){
    if(!activeRollbackStopped){activeRollbackStopped=true;throw Error('interrupted');}
  }})).code,'LARGE_EVENT_ROLLBACK_INTERRUPTED_OR_CHANGED');
  assert.equal((await rollbackSyntheticEventBatches(activeBatch)).code,'SYNTHETIC_EVENT_BATCHES_ROLLED_BACK');
  assert.equal((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${largeEvent};`)[0].length,0);
  assert.equal((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${largeEvent};`)[0].length,0);
  assert.equal((await sql`SELECT user_id FROM fam_event_registrations WHERE event_id=${secondEvent};`)[0].length,0);
  assert.equal((await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${emptyEvent};`)[0].length,0);
  // The linked catalog step must use the same journal and permit read-only
  // checkpoint verification without silently repairing missing records.
  const linkedRun='synthetic-linked-'+randomUUID();
  const linked=createLinkedEventRegistrationImporter(sql,{runId:linkedRun});
  const linkedPlan={...mixedRegistration,occupancy:mixedOccupancy};
  assert.equal((await linked.importBatch(linkedPlan)).code,'SYNTHETIC_EVENT_BATCHES_IMPORTED');
  const readonlyQuery=tx=>(strings,...values)=>{
    if(!/^\s*SELECT\b/i.test(strings[0]))throw Error('read_only');
    return tx(strings,...values);
  };
  const readonly=readonlyQuery(sql);
  readonly.begin=callback=>sql.begin(tx=>callback(readonlyQuery(tx)));
  const replay=await createLinkedEventRegistrationImporter(readonly,{runId:linkedRun}).importBatch(linkedPlan);
  assert.equal(replay.inserted,0);assert.equal(replay.unchanged,mixedRegistration.rows.length);
  const missingJournal=await createLinkedEventRegistrationImporter(readonly,{runId:'synthetic-linked-'+randomUUID()}).importBatch(linkedPlan);
  assert.equal(missingJournal.ok,false);
  assert.equal((await rollbackSyntheticEventBatches({sql,runId:linkedEventBatchRunId(linkedRun),
    registration:mixedRegistration,occupancy:mixedOccupancy,
    expectedDigest:syntheticEventRollbackDigest(mixedRegistration,mixedOccupancy)})).code,'SYNTHETIC_EVENT_BATCHES_ROLLED_BACK');
  console.log('SYNTHETIC_LARGE_EVENT_PASS: 501 active registrations, mixed events, interrupted import and rollback, scope conflict');
  console.log('SYNTHETIC_EVENT_BATCH_ROLLBACK_PASS: resume, conflict, empty event and existing occupancy');
  console.log('YDB_SYNTHETIC_EVENT_REGISTRATION_IMPORT_PASS: transaction, source IDs, cancelled history, nullable/microsecond timestamps, exact retry and occupancy recovery');
}finally{
  if(connected){
    await sql.begin(async tx=>{
      await tx`DELETE FROM fam_event_registrations WHERE event_id IN (${eventId},${secondEvent},${emptyEvent},${largeEvent});`;
      await tx`DELETE FROM fam_event_occupancy WHERE event_id IN (${eventId},${secondEvent},${emptyEvent},${largeEvent});`;
      await tx`DELETE FROM fam_listings WHERE id IN (${eventId},${secondEvent},${emptyEvent},${largeEvent});`;
      await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject IN (${ownerId},${firstUserId},${secondUserId},${cancelledUserId});`;
      for(const userId of largeUsers)await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${userId};`;
    });
  }
  await driver.close();
}
