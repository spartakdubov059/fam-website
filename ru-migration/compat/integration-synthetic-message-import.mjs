import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { legacyMessageReviewDigest } from './message-migration.mjs';
import { exportLegacyMessages } from './message-source-export.mjs';
import { createMessageYdbImporter } from './message-ydb-import.mjs';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

// Disposable-YDB rehearsal only. All participants, message text, and links are synthetic.
const senderId=randomUUID(),receiverId=randomUUID(),outsiderId=randomUUID();
const listingId=randomUUID(),firstId=randomUUID(),secondId=randomUUID(),deletedParticipantId=randomUUID(),rollbackId=randomUUID();
const schoolId=`synthetic-message-${randomUUID()}`,otherSchoolId=`synthetic-message-other-${randomUUID()}`;
const issuer=`https://synthetic-message-${randomUUID()}.invalid`;
const sourceRows=[
  {id:firstId,sender_id:senderId,receiver_id:receiverId,listing_id:listingId,body:'Synthetic linked message',is_read:true,created_at:'2026-11-20T10:00:00.123456Z'},
  {id:secondId,sender_id:receiverId,receiver_id:senderId,listing_id:null,body:'Synthetic direct message',is_read:false,created_at:'2026-11-21T11:01:02Z'},
  {id:deletedParticipantId,sender_id:null,receiver_id:receiverId,listing_id:null,body:'Synthetic archived message from a deleted account',is_read:true,created_at:'2026-11-22T12:00:00Z'},
];
const profiles=[{user_id:senderId,school_id:schoolId},{user_id:receiverId,school_id:schoolId},{user_id:outsiderId,school_id:otherSchoolId}];
const listings=[{listing_id:listingId,owner_id:receiverId,school_id:schoolId}];
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const exportRows=async rows=>{
  const snapshot={ok:true,messages:rows,sourceDigest:digest('fam-ru-public-messages-v1',rows),
    snapshotDigest:digest('fam-ru-messages-snapshot-v1',rows)};
  return exportLegacyMessages({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}},profiles,listings,
    // Synthetic content review only; it proves no real reviewer authority.
    reviewManifest:rows.map(row=>({source_id:row.id,source_sha256:legacyMessageReviewDigest(row),decision:'approved'})),
  });
};
const exported=await exportRows(sourceRows);
assert.equal(exported.ok,true,JSON.stringify(exported));
assert.equal(exported.source_table,'public.messages');
assert.equal(exported.live_import_authorized,false);
const mapped=exported.mapping;
assert.equal(mapped.ok,true,JSON.stringify(mapped));
assert.equal(mapped.live_import_authorized,false);
const driver=new Driver('grpc://127.0.0.1:2136/local');
let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    for(const [userId,userSchool] of [[senderId,schoolId],[receiverId,schoolId],[outsiderId,otherSchoolId]])
      await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
        VALUES (${issuer},${userId},${userId},${userSchool},'student',true);`;
    await tx`INSERT INTO fam_listings
      (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
      VALUES (${listingId},${receiverId},${schoolId},'Synthetic listing','Synthetic listing description','Учёба','Бесплатно',false,'','','',
        Unwrap(CAST(0 AS Uint32)),'','none','active',Unwrap(CAST('2026-11-20T09:00:00Z' AS Timestamp)));`;
  });
  const importer=createMessageYdbImporter(sql);
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted:3,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted:0,unchanged:3,live_import_authorized:false});
  const repository=createYdbListingsRepository(sql);
  assert.equal(await repository.countUnreadIncomingMessages(senderId,schoolId),1);
  assert.equal(await repository.countUnreadIncomingMessages(receiverId,schoolId),0);
  assert.equal(await repository.countUnreadIncomingMessages(senderId,otherSchoolId),0);
  await repository.markMessageRead(senderId,schoolId,secondId);
  assert.equal(await repository.countUnreadIncomingMessages(senderId,schoolId),0);
  // Restore the synthetic fixture before the exact replay comparison below.
  await sql`UPDATE fam_messages SET is_read=false WHERE id=${secondId} AND school_id=${schoolId};`;
  const rollbackRow={id:rollbackId,sender_id:senderId,receiver_id:receiverId,listing_id:null,
    body:'Synthetic row that must roll back',is_read:false,created_at:'2026-11-19T09:00:00Z'};
  const conflictRow={...sourceRows[0],body:'Conflicting synthetic text'};
  const conflictExport=await exportRows([rollbackRow,conflictRow]);
  assert.equal(conflictExport.ok,true,JSON.stringify(conflictExport));
  const conflictingBatch=conflictExport.mapping;
  assert.equal(conflictingBatch.ok,true,JSON.stringify(conflictingBatch));
  assert.equal((await importer.importBatch(conflictingBatch)).code,'MESSAGE_TARGET_CONFLICT');
  assert.equal((await sql`SELECT id FROM fam_messages WHERE id=${rollbackId};`)[0].length,0,
    'earlier insert must roll back after a later conflict');
  const restored=[];
  for(const row of mapped.rows){
    const result=(await sql`SELECT id,sender_id,receiver_id,school_id,listing_id,body,is_read,
      created_at=CAST(${row.created_at} AS Timestamp) AS exact_timestamp FROM fam_messages WHERE id=${row.id};`)[0];
    assert.equal(result.length,1);
    restored.push(result[0]);
  }
  assert.deepEqual(restored.map(row=>({id:row.id,sender_id:row.sender_id,receiver_id:row.receiver_id,school_id:row.school_id,
    listing_id:row.listing_id,body:row.body,is_read:row.is_read,exact_timestamp:row.exact_timestamp})),[
    ...mapped.rows.map(row=>({id:row.id,sender_id:row.sender_id,receiver_id:row.receiver_id,school_id:row.school_id,
      listing_id:row.listing_id,body:row.body,is_read:row.is_read,exact_timestamp:true})),
  ]);
  console.log('YDB_SYNTHETIC_MESSAGE_IMPORT_PASS: participant/listing checks, nullable deleted participant, original IDs, exact body/read state/timestamps, idempotent replay, conflict rollback');
}finally{
  if(connected){
    await sql.begin(async tx=>{
      await tx`DELETE FROM fam_messages WHERE id IN (${firstId},${secondId},${deletedParticipantId},${rollbackId});`;
      await tx`DELETE FROM fam_listings WHERE id=${listingId};`;
      await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
    });
  }
  await driver.close();
}
