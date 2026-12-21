import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacyIdeas} from './idea-source-export.mjs';
import {importLinkedIdeaBatches} from './linked-row-batches.mjs';
import {verifyStagingInstance,ydbPort} from './local-staging/staging-config.mjs';
import {createIdeaYdbImporter} from './idea-ydb-import.mjs';

const user='edededed-eded-4ded-8ded-edededed0101';
const ideaId='edededed-eded-4ded-8ded-edededed0102';
const rollbackIdeaId='edededed-eded-4ded-8ded-edededed0103';
const rejectedIdeaId='edededed-eded-4ded-8ded-edededed0104';
const school='lyceum_3';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sourceDigest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const firstSource=`${user}/idea_edededed-eded-4ded-8ded-edededed0201.jpg`;
const secondSource=`${user}/idea_edededed-eded-4ded-8ded-edededed0202.png`;
const rollbackSources=[`${user}/idea_edededed-eded-4ded-8ded-edededed0301.jpg`,
  `${user}/idea_edededed-eded-4ded-8ded-edededed0302.jpg`];

async function makePlan(targetIdea,sourcePaths,aiStatus='approved'){
  const sourceIdea={id:targetIdea,user_id:user,school_id:school,text:'Synthetic idea for migration',
    ai_status:aiStatus,ai_summary:'Synthetic summary',ai_reason:null,admin_status:'new',
    created_at:'2026-11-27T08:59:58.123456Z',image_paths:sourcePaths};
  const profiles=[{user_id:user,school_id:school}];
  const stored=new Map();
  const mediaStore={
    async put({userId,bytes,sourceSha256,idempotencyKey}){
      const suffix=idempotencyKey.slice(20,32);
      const key=`pending/${userId}/dddddddd-dddd-4ddd-8ddd-${suffix}.webp`;
      const output=Buffer.concat([Buffer.from('synthetic-webp:'),bytes]);stored.set(key,output);
      return {key,contentType:'image/webp',bytes:output.length,sha256:hash(output),sourceSha256,created:true};
    },
    async get(key){return stored.get(key);},async delete(key){stored.delete(key);},
  };
  const ideas=[sourceIdea];
  const snapshot={ok:true,ideas,ideasDigest:sourceDigest('fam-ru-public-ideas-v1',ideas),
    snapshotDigest:sourceDigest('fam-ru-ideas-snapshot-v1',ideas)};
  const exported=await exportLegacyIdeas({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}},profiles,mediaStore,
    readSourceObject:async ({key,userId})=>({bytes:Buffer.from(`synthetic-source:${userId}:${key}`),
      contentType:key.endsWith('.png')?'image/png':'image/jpeg'})});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.equal(exported.source_table,'public.ideas');
  assert.equal(exported.row_count,1);
  assert.equal(exported.live_import_authorized,false);
  assert.equal(exported.content.live_import_authorized,false);
  assert.equal(exported.media.live_import_authorized,false);
  return {content:exported.content,media:exported.media};
}

async function run(){
  if(ydbPort!==2136)await verifyStagingInstance();
  const driver=new Driver('grpc://127.0.0.1:'+ydbPort+'/local',{'ydb.sdk.enable_discovery':false});
  let ready=false,fixtureReserved=false,fixtureKeys=[];
  try{
    await driver.ready();
    ready=true;
    const client=query(driver);
    const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
    sql.begin=client.begin.bind(client);
    const importer=createIdeaYdbImporter(sql);
    const plan=await makePlan(ideaId,[firstSource,secondSource]);
    const rollbackPlan=await makePlan(rollbackIdeaId,rollbackSources);
    const rejectedPlan=await makePlan(rejectedIdeaId,[`${user}/idea_edededed-eded-4ded-8ded-edededed0203.jpg`],'rejected');
    fixtureKeys=[...new Set([...plan.media.pending_media,...rollbackPlan.media.pending_media,
      ...rejectedPlan.media.pending_media].map(row=>row.object_key))];
    if((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id = ${user} LIMIT 1;`)[0].length
        ||(await sql`SELECT id FROM fam_ideas WHERE id IN (${ideaId},${rollbackIdeaId},${rejectedIdeaId}) LIMIT 3;`)[0].length)
      throw new Error('synthetic idea import fixture identity collision; refusing to alter existing rows');
    for(const key of fixtureKeys){
      if((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${key} LIMIT 1;`)[0].length)
        throw new Error('synthetic idea import fixture media collision; refusing to alter existing rows');
    }
    fixtureReserved=true;
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES ('https://synthetic.invalid',${user},${user},${school},'student',true);`;
    assert.equal(plan.media.idea_review_states.length,1);
    const imported=await importer.importBatch(plan.content,plan.media);
    assert.deepEqual(imported,{ok:true,code:'IDEA_BATCH_IMPORTED',inserted:1,unchanged:0,inserted_images:2,unchanged_images:0,live_import_authorized:false});
    const dbIdea=(await sql`SELECT image_status,ai_status FROM fam_ideas WHERE id = ${ideaId};`)[0][0];
    assert.equal(dbIdea.image_status,'pending');assert.equal(dbIdea.ai_status,'pending');
    const links=(await sql`SELECT image_index,object_key,user_id,school_id FROM fam_idea_images WHERE idea_id = ${ideaId};`)[0];
    assert.equal(links.length,2);
    for(const [index,link] of [...links].sort((a,b)=>Number(a.image_index)-Number(b.image_index)).entries()){
      assert.equal(Number(link.image_index),index);assert.equal(link.user_id,user);assert.equal(link.school_id,school);
      const media=(await sql`SELECT status,user_id FROM fam_pending_media WHERE object_key = ${link.object_key};`)[0][0];
      assert.equal(media.status,'linked');assert.equal(media.user_id,user);
    }
    assert.deepEqual(await importer.importBatch(plan.content,plan.media),{ok:true,code:'IDEA_BATCH_IMPORTED',inserted:0,unchanged:1,inserted_images:0,unchanged_images:2,live_import_authorized:false});
    const replay=await importLinkedIdeaBatches({async importBatch(chunk){
      return importer.importBatch(chunk.content,chunk.media);
    }},plan,1);
    assert.deepEqual([replay.inserted,replay.unchanged],[0,1]);

    const rejectedImport=await importer.importBatch(rejectedPlan.content,rejectedPlan.media);
    assert.deepEqual(rejectedImport,{ok:true,code:'IDEA_BATCH_IMPORTED',inserted:1,unchanged:0,inserted_images:1,unchanged_images:0,live_import_authorized:false});
    const rejectedState=(await sql`SELECT image_status,ai_status FROM fam_ideas WHERE id = ${rejectedIdeaId};`)[0][0];
    assert.equal(rejectedState.image_status,'pending');assert.equal(rejectedState.ai_status,'rejected');
    assert.deepEqual(await importer.importBatch(rejectedPlan.content,rejectedPlan.media),
      {ok:true,code:'IDEA_BATCH_IMPORTED',inserted:0,unchanged:1,inserted_images:0,unchanged_images:1,live_import_authorized:false});

    // A conflicting second object must roll the entire YDB transaction back.
    const collision=rollbackPlan.media.idea_images[1].object_key;
    await sql`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
      VALUES (${collision},${user},CurrentUtcTimestamp(),'linked','',CurrentUtcTimestamp());`;
    const refused=await importer.importBatch(rollbackPlan.content,rollbackPlan.media);
    assert.equal(refused.code,'IDEA_IMAGE_TARGET_MEDIA_CONFLICT');
    assert.equal((await sql`SELECT idea_id FROM fam_idea_images WHERE idea_id = ${rollbackIdeaId};`)[0].length,0);
    assert.equal((await sql`SELECT id FROM fam_ideas WHERE id = ${rollbackIdeaId};`)[0].length,0);
    const firstKey=rollbackPlan.media.idea_images[0].object_key;
    assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${firstKey};`)[0].length,0);
    console.log('SYNTHETIC_IDEA_IMAGE_YDB_IMPORT_PASS');
  }finally{
    try{
      if(ready&&fixtureReserved)await sqlCleanup(driver,user,ideaId,rollbackIdeaId,rejectedIdeaId,fixtureKeys);
    }finally{await driver.close();}
  }
}

async function sqlCleanup(driver,owner,first,second,third,objectKeys){
  const client=query(driver);
  const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  await sql`DELETE FROM fam_idea_images WHERE idea_id IN (${first},${second},${third});`;
  for(const key of objectKeys)await sql`DELETE FROM fam_pending_media WHERE object_key = ${key} AND user_id = ${owner};`;
  await sql`DELETE FROM fam_ideas WHERE id IN (${first},${second},${third});`;
  await sql`DELETE FROM fam_user_profiles WHERE issuer = 'https://synthetic.invalid' AND subject = ${owner} AND user_id = ${owner};`;
}

run().catch(error=>{console.error(error);process.exitCode=1;});
