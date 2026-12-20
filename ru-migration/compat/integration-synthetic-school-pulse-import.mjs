import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { exportLegacySchoolPulse } from './school-pulse-source-export.mjs';
import { createSchoolPulseYdbImporter } from './school-pulse-ydb-import.mjs';
import { createYdbListingsRepository } from '../app/backend/repositories/ydb-listings.mjs';

// Disposable-YDB rehearsal only. All identities and content are synthetic.
const schoolId=`synthetic-pulse-import-${randomUUID()}`;
const issuer=`https://synthetic-pulse-import-${randomUUID()}.invalid`;
const authorId=randomUUID(),voterId=randomUUID();
const announcementId=randomUUID(),pollId=randomUUID(),conflictPollId=randomUUID();
const createdAt='2099-11-24T11:00:00.123456Z';
const publishedAt='2099-11-24T12:00:00.123456Z';
const expiresAt='2099-12-08T12:00:00.654321Z';
const closesAt='2099-12-01T12:00:00.987654Z';
const voteAt='2099-11-24T12:01:00.111222Z';
const conflictPollCreated='2099-11-24T12:00:00.222333Z';
const conflictPollCloses='2099-11-25T12:00:00.333444Z';
const goodInput={
  announcements:[{id:announcementId,school_id:schoolId,author_id:authorId,title:'Synthetic notice',body:'Synthetic notice body',
    kind:'news',event_starts_at:null,created_at:createdAt,published_at:publishedAt,expires_at:expiresAt}],
  polls:[{id:pollId,school_id:schoolId,author_id:authorId,question:'Synthetic poll question',options:['Synthetic yes','Synthetic no'],
    created_at:publishedAt,closes_at:closesAt}],
  votes:[{poll_id:pollId,voter_id:voterId,choice_index:1,created_at:voteAt}],
};
const digest=value=>createHash('sha256').update(JSON.stringify(['fam-ru-school-pulse-source-v1',value])).digest('hex');
const exportPulse=async(input,profiles)=>{
  const snapshotValue={...input,profiles};
  const snapshot={ok:true,...snapshotValue,snapshotDigest:digest(snapshotValue)};
  return exportLegacySchoolPulse({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}}});
};
const sourceProfiles=[authorId,voterId].map(id=>({id,school_id:schoolId}));
const exported=await exportPulse(goodInput,sourceProfiles);
assert.equal(exported.ok,true,JSON.stringify(exported));assert.equal(exported.live_import_authorized,false);
const mapped=exported.mapping;
const conflictExport=await exportPulse({announcements:[{...goodInput.announcements[0],id:randomUUID()}],polls:[
  {id:conflictPollId,school_id:schoolId,author_id:authorId,question:'Source poll question',options:['Synthetic yes','Synthetic no'],
    created_at:conflictPollCreated,closes_at:conflictPollCloses}],votes:[]},
  [{id:authorId,school_id:schoolId}]);
assert.equal(conflictExport.ok,true,JSON.stringify(conflictExport));
const conflictMapped=conflictExport.mapping;

const port=Number(process.env.FAM_RU_SYNTHETIC_YDB_PORT || 2136);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('invalid synthetic YDB port');
const driver=new Driver(`grpc://127.0.0.1:${port}/local`,{'ydb.sdk.enable_discovery':false});
let sql,connected=false,reserved=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',error=>console.error('YDB_SYNTHETIC_SCHOOL_PULSE_IMPORT_ISSUES',JSON.stringify(error?.issues??[])));return statement;};
  sql.begin=callback=>client.begin(tx=>callback(async(strings,...values)=>{
    try{return await tx(strings,...values);}
    catch(error){console.error('YDB_SYNTHETIC_SCHOOL_PULSE_TX_ISSUES',JSON.stringify(error?.issues??error?.cause?.issues??[]));throw error;}
  }));
  const collision=(await sql`SELECT announcement_id FROM fam_school_announcements WHERE announcement_id=${announcementId};`)[0].length
    +(await sql`SELECT poll_id FROM fam_school_polls WHERE poll_id IN (${pollId},${conflictPollId});`)[0].length
    +(await sql`SELECT user_id FROM fam_user_profiles WHERE issuer=${issuer};`)[0].length;
  if(collision||(await sql`SELECT announcement_id FROM fam_school_announcements WHERE school_id=${schoolId} LIMIT 1;`)[0].length)throw new Error('synthetic school-pulse fixture collision; refusing to alter existing rows');
  reserved=true;
  await sql.begin(async tx=>{
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${authorId},${authorId},${schoolId},'school_admin',true);`;
    await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES (${issuer},${voterId},${voterId},${schoolId},'student',true);`;
    await tx`INSERT INTO fam_school_polls (poll_id,school_id,author_id,question,options_json,closes_at,created_at)
      VALUES (${conflictPollId},${schoolId},${authorId},'Target poll question','["Synthetic yes","Synthetic no"]',
        Unwrap(CAST(${conflictPollCloses} AS Timestamp)),Unwrap(CAST(${conflictPollCreated} AS Timestamp)));`;
  });
  const importer=createSchoolPulseYdbImporter(sql,{schoolIds:new Set([schoolId]),onError:error=>console.error('YDB_SYNTHETIC_SCHOOL_PULSE_IMPORT_FAILURE',JSON.stringify({message:error?.message,stack:error?.stack,cause:error?.cause?.message,issues:error?.issues??error?.cause?.issues??[]}))});
  assert.deepEqual(await importer.importBatch(mapped),{
    ok:true,code:'SCHOOL_PULSE_BATCH_IMPORTED',inserted:{announcements:1,polls:1,votes:1},
    unchanged:{announcements:0,polls:0,votes:0},live_import_authorized:false,
  });
  const announcement=(await sql`SELECT author_id=${authorId} AS author_preserved,
      created_at=CAST(${createdAt} AS Timestamp?) AS source_created_at,
      published_at=CAST(${publishedAt} AS Timestamp) AS published_at,
      expires_at=CAST(${expiresAt} AS Timestamp) AS expires_at
    FROM fam_school_announcements WHERE announcement_id=${announcementId};`)[0];
  assert.deepEqual(announcement,[{author_preserved:true,source_created_at:true,published_at:true,expires_at:true}]);
  const poll=(await sql`SELECT author_id=${authorId} AS author_preserved,options_json='["Synthetic yes","Synthetic no"]' AS options_preserved,
      created_at=CAST(${publishedAt} AS Timestamp) AS created_at,closes_at=CAST(${closesAt} AS Timestamp) AS closes_at
    FROM fam_school_polls WHERE poll_id=${pollId};`)[0];
  assert.deepEqual(poll,[{author_preserved:true,options_preserved:true,created_at:true,closes_at:true}]);
  const vote=(await sql`SELECT school_id=${schoolId} AS school_preserved,choice_index=1 AS choice_preserved,
      created_at=CAST(${voteAt} AS Timestamp) AS created_at
    FROM fam_school_poll_votes WHERE poll_id=${pollId} AND voter_id=${voterId};`)[0];
  assert.deepEqual(vote,[{school_preserved:true,choice_preserved:true,created_at:true}]);
  assert.deepEqual(await importer.importBatch(mapped),{
    ok:true,code:'SCHOOL_PULSE_BATCH_IMPORTED',inserted:{announcements:0,polls:0,votes:0},
    unchanged:{announcements:1,polls:1,votes:1},live_import_authorized:false,
  });

  // Verify the actual API repository projection with a sufficiently large poll.
  await sql.begin(async tx => {
    for (let i=0;i<4;i++) {
      const id=randomUUID();
      await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
        VALUES (${issuer},${id},${id},${schoolId},'student',true);`;
      await tx`INSERT INTO fam_school_poll_votes (poll_id,voter_id,school_id,choice_index,created_at)
        VALUES (${pollId},${id},${schoolId},1,CurrentUtcTimestamp());`;
    }
  });
  const repository=createYdbListingsRepository(sql);
  const authorPoll=(await repository.listSchoolPulse(schoolId,authorId)).polls.find(p=>p.id===pollId);
  const voterPoll=(await repository.listSchoolPulse(schoolId,voterId)).polls.find(p=>p.id===pollId);
  assert.equal(authorPoll.total_votes,5);
  assert.equal(authorPoll.counts,null,'non-voters must not receive the distribution');
  assert.deepEqual(voterPoll.counts,[0,5],'a voter can see the aggregate');

  const conflictAnnouncementId=randomUUID();
  assert.equal((await sql`SELECT announcement_id FROM fam_school_announcements WHERE announcement_id=${conflictAnnouncementId};`)[0].length,0,
    'generated rollback fixture ID must be unused');
  const conflictRows={...conflictMapped,announcements:[{...conflictMapped.announcements[0],announcement_id:conflictAnnouncementId}]};
  assert.equal((await sql`SELECT announcement_id FROM fam_school_announcements WHERE announcement_id=${conflictAnnouncementId};`)[0].length,0);
  const rejected=await importer.importBatch(conflictRows);
  assert.deepEqual(rejected,{ok:false,code:'SCHOOL_POLL_TARGET_CONFLICT',live_import_authorized:false});
  assert.equal((await sql`SELECT announcement_id FROM fam_school_announcements WHERE announcement_id=${conflictAnnouncementId};`)[0].length,0,
    'earlier inserted announcement must roll back with the poll conflict');
  const unchangedTarget=(await sql`SELECT question='Target poll question' AS target_unchanged
    FROM fam_school_polls WHERE poll_id=${conflictPollId};`)[0];
  assert.deepEqual(unchangedTarget,[{target_unchanged:true}]);

  // Exercise the new multi-transaction path on the real disposable YDB.
  // All generated IDs belong exclusively to this random synthetic school.
  assert.equal((await sql`SELECT announcement_id FROM fam_school_announcements WHERE school_id=${schoolId} LIMIT 1;`)[0].length,1);
  const batchIds=Array.from({length:3},()=>randomUUID());
  const batch={...mapped,announcements:batchIds.map(id=>({...mapped.announcements[0],announcement_id:id})),polls:[],votes:[]};
  const batchImporter=createSchoolPulseYdbImporter(sql,{schoolIds:new Set([schoolId]),batchSize:2});
  const batchResult=await batchImporter.importBatch(batch);
  assert.equal(batchResult.ok,true,JSON.stringify(batchResult));
  assert.equal(batchResult.inserted.announcements,3);
  const batchReplay=await batchImporter.importBatch(batch);
  assert.equal(batchReplay.ok,true,JSON.stringify(batchReplay));
  assert.equal(batchReplay.unchanged.announcements,3);

  const wrongSchool=createSchoolPulseYdbImporter(sql,{schoolIds:new Set([`${schoolId}-other`])});
  assert.equal((await wrongSchool.importBatch(mapped)).code,'INVALID_SCHOOL_PULSE_IMPORT_ROW');
  console.log('YDB_SYNTHETIC_SCHOOL_PULSE_IMPORT_PASS: exact timestamps, linked records, idempotent replay, conflict rollback');
}finally{
  if(connected&&reserved)await sql.begin(async tx=>{
    await tx`DELETE FROM fam_school_poll_votes WHERE poll_id IN (${pollId},${conflictPollId});`;
    await tx`DELETE FROM fam_school_announcements WHERE school_id=${schoolId};`;
    await tx`DELETE FROM fam_school_polls WHERE poll_id IN (${pollId},${conflictPollId});`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer};`;
  });
  await driver.close();
}
