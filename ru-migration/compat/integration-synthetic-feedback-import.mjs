import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacyFeedback,legacyFeedbackReviewDigest} from './feedback-source-export.mjs';
import {importLinkedRowBatches} from './linked-row-batches.mjs';
import {verifyStagingInstance,ydbPort} from './local-staging/staging-config.mjs';
import {createFeedbackYdbImporter} from './feedback-ydb-import.mjs';

// Disposable-YDB rehearsal. All identities and feedback are synthetic.
const userId=randomUUID(),listingId=randomUUID(),feedbackId=randomUUID(),rollbackId='00000000-0000-4000-8000-000000000001';
const schoolId=`synthetic-feedback-${randomUUID()}`,issuer=`https://synthetic-feedback-${randomUUID()}.invalid`;
const source=[{id:feedbackId,event_id:listingId,user_id:userId,stars:5,text:'Synthetic feedback body',created_at:'2026-11-20T10:00:00.123456Z'}];
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const exportRows=async rows=>{
  const snapshot={ok:true,feedbacks:rows,sourceDigest:digest('fam-ru-public-feedbacks-v1',rows),
    snapshotDigest:digest('fam-ru-feedbacks-snapshot-v1',rows)};
  return exportLegacyFeedback({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}},
    profiles:[{user_id:userId}],listings:[{id:listingId}],
    reviewManifest:rows.map(row=>({source_id:row.id,source_sha256:legacyFeedbackReviewDigest(row),decision:'approved'})),
  });
};
const exported=await exportRows(source);
assert.equal(exported.ok,true,JSON.stringify(exported));
assert.equal(exported.source_table,'public.feedbacks');assert.equal(exported.live_import_authorized,false);
const mapped=exported.mapping;
if(ydbPort!==2136)await verifyStagingInstance();
const driver=new Driver(`grpc://127.0.0.1:${ydbPort}/local`,{'ydb.sdk.enable_discovery':false});let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${userId},${userId},${schoolId},'student',true);`;
    await tx`INSERT INTO fam_listings
      (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
      VALUES (${listingId},${userId},${schoolId},'Synthetic listing','Synthetic listing description','Учёба','Бесплатно',false,'','','',
      Unwrap(CAST(0 AS Uint32)),'','none','active',Unwrap(CAST('2026-11-20T09:00:00Z' AS Timestamp)));`;
  });
  const importer=createFeedbackYdbImporter(sql);
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'FEEDBACK_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'FEEDBACK_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
  const stored=(await sql`SELECT id,event_id,user_id,stars,text,created_at=CAST('2026-11-20T10:00:00.123456Z' AS Timestamp) AS exact_timestamp
    FROM fam_feedbacks WHERE id=${feedbackId};`)[0];
  assert.deepEqual(stored,[{id:feedbackId,event_id:listingId,user_id:userId,stars:5,text:'Synthetic feedback body',exact_timestamp:true}]);
  const conflictExport=await exportRows([{...source[0],text:'Different synthetic text'}]);
  assert.equal(conflictExport.ok,true,JSON.stringify(conflictExport));
  const conflict=conflictExport.mapping;
  assert.equal((await importer.importBatch(conflict)).code,'FEEDBACK_TARGET_CONFLICT');
  const rollbackExport=await exportRows([{...source[0],id:rollbackId},{...source[0],text:'Conflicting synthetic text'}]);
  assert.equal(rollbackExport.ok,true,JSON.stringify(rollbackExport));
  const rollbackPlan=rollbackExport.mapping;
  assert.equal((await importer.importBatch(rollbackPlan)).code,'FEEDBACK_TARGET_CONFLICT');
  assert.equal((await sql`SELECT id FROM fam_feedbacks WHERE id=${rollbackId};`)[0].length,0,'earlier write must roll back');
  const large=await exportRows(Array.from({length:501},()=>({...source[0],id:randomUUID()})));
  assert.equal(large.ok,true,JSON.stringify(large));
  let calls=0;
  const interrupted={async importBatch(batch){
    if(++calls===2)throw Error('synthetic interruption');
    return importer.importBatch(batch);
  }};
  assert.equal((await importLinkedRowBatches('feedback',interrupted,large.mapping)).ok,false);
  const resumed=await importLinkedRowBatches('feedback',importer,large.mapping);
  assert.deepEqual([resumed.inserted,resumed.unchanged],[251,250]);
  const replay=await importLinkedRowBatches('feedback',importer,large.mapping);
  assert.deepEqual([replay.inserted,replay.unchanged],[0,501]);
  console.log('SYNTHETIC_FEEDBACK_LARGE_RESUME_PASS: 501 rows');
  console.log('YDB_SYNTHETIC_FEEDBACK_IMPORT_PASS: source IDs and author link preserved, text/timestamp verified, idempotency and conflict rollback; no public author projection');
}finally{
  if(connected)await sql.begin(async tx=>{
    await tx`DELETE FROM fam_feedbacks WHERE event_id=${listingId};`;
    await tx`DELETE FROM fam_listings WHERE id=${listingId};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
