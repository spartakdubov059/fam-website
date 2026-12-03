import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {mapLegacyIdeaImages} from './idea-image-migration.mjs';
import {createIdeaImageYdbImporter} from './idea-image-ydb-import.mjs';

const user='edededed-eded-4ded-8ded-edededed0101';
const ideaId='edededed-eded-4ded-8ded-edededed0102';
const rollbackIdeaId='edededed-eded-4ded-8ded-edededed0103';
const school='lyceum_3';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const firstSource=`${user}/idea_edededed-eded-4ded-8ded-edededed0201.jpg`;
const secondSource=`${user}/idea_edededed-eded-4ded-8ded-edededed0202.png`;
const rollbackSources=[`${user}/idea_edededed-eded-4ded-8ded-edededed0301.jpg`,
  `${user}/idea_edededed-eded-4ded-8ded-edededed0302.jpg`];

async function makePlan(targetIdea,sourcePaths){
  const sourceIdea={id:targetIdea,user_id:user,school_id:school,created_at:'2026-11-27T08:59:58.123456Z',image_paths:sourcePaths};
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
  const result=await mapLegacyIdeaImages([sourceIdea],{profiles,mediaStore,readSourceObject:async ({key,userId})=>({
    bytes:Buffer.from(`synthetic-source:${userId}:${key}`),contentType:key.endsWith('.png')?'image/png':'image/jpeg',
  })});
  assert.equal(result.ok,true,JSON.stringify(result));
  return result;
}

async function run(){
  const driver=new Driver('grpc://127.0.0.1:2136/local');
  let ready=false,fixtureReserved=false,fixtureKeys=[];
  try{
    await driver.ready();
    ready=true;
    const client=query(driver);
    const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
    sql.begin=client.begin.bind(client);
    const importer=createIdeaImageYdbImporter(sql);
    const plan=await makePlan(ideaId,[firstSource,secondSource]);
    const rollbackPlan=await makePlan(rollbackIdeaId,rollbackSources);
    fixtureKeys=[...new Set([...plan.pending_media,...rollbackPlan.pending_media].map(row=>row.object_key))];
    if((await sql`SELECT user_id FROM fam_user_profiles WHERE user_id = ${user} LIMIT 1;`)[0].length
        ||(await sql`SELECT id FROM fam_ideas WHERE id IN (${ideaId},${rollbackIdeaId}) LIMIT 2;`)[0].length)
      throw new Error('synthetic idea import fixture identity collision; refusing to alter existing rows');
    for(const key of fixtureKeys){
      if((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${key} LIMIT 1;`)[0].length)
        throw new Error('synthetic idea import fixture media collision; refusing to alter existing rows');
    }
    fixtureReserved=true;
    await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
      VALUES ('https://synthetic.invalid',${user},${user},${school},'student',true);`;
    await sql`INSERT INTO fam_ideas (id,user_id,school_id,text,image_status,ai_status,ai_summary,ai_reason,admin_status,created_at)
      VALUES (${ideaId},${user},${school},'synthetic idea text','none','approved','','','new',CurrentUtcTimestamp());`;
    await sql`INSERT INTO fam_ideas (id,user_id,school_id,text,image_status,ai_status,ai_summary,ai_reason,admin_status,created_at)
      VALUES (${rollbackIdeaId},${user},${school},'synthetic rollback idea','none','approved','','','new',CurrentUtcTimestamp());`;
    assert.equal(plan.idea_review_states.length,1);
    const imported=await importer.importBatch(plan);
    assert.deepEqual(imported,{ok:true,code:'IDEA_IMAGE_BATCH_IMPORTED',inserted_images:2,unchanged_images:0,live_import_authorized:false});
    const dbIdea=(await sql`SELECT image_status,ai_status FROM fam_ideas WHERE id = ${ideaId};`)[0][0];
    assert.equal(dbIdea.image_status,'pending');assert.equal(dbIdea.ai_status,'pending');
    const links=(await sql`SELECT image_index,object_key,user_id,school_id FROM fam_idea_images WHERE idea_id = ${ideaId};`)[0];
    assert.equal(links.length,2);
    for(const [index,link] of [...links].sort((a,b)=>Number(a.image_index)-Number(b.image_index)).entries()){
      assert.equal(Number(link.image_index),index);assert.equal(link.user_id,user);assert.equal(link.school_id,school);
      const media=(await sql`SELECT status,user_id FROM fam_pending_media WHERE object_key = ${link.object_key};`)[0][0];
      assert.equal(media.status,'linked');assert.equal(media.user_id,user);
    }
    assert.deepEqual(await importer.importBatch(plan),{ok:true,code:'IDEA_IMAGE_BATCH_IMPORTED',inserted_images:0,unchanged_images:2,live_import_authorized:false});

    // A conflicting second object must roll the entire YDB transaction back.
    const collision=rollbackPlan.idea_images[1].object_key;
    await sql`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
      VALUES (${collision},${user},CurrentUtcTimestamp(),'linked','',CurrentUtcTimestamp());`;
    const refused=await importer.importBatch(rollbackPlan);
    assert.equal(refused.code,'IDEA_IMAGE_TARGET_MEDIA_CONFLICT');
    assert.equal((await sql`SELECT idea_id FROM fam_idea_images WHERE idea_id = ${rollbackIdeaId};`)[0].length,0);
    assert.equal((await sql`SELECT image_status FROM fam_ideas WHERE id = ${rollbackIdeaId};`)[0][0].image_status,'none');
    const firstKey=rollbackPlan.idea_images[0].object_key;
    assert.equal((await sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${firstKey};`)[0].length,0);
    console.log('SYNTHETIC_IDEA_IMAGE_YDB_IMPORT_PASS');
  }finally{
    try{
      if(ready&&fixtureReserved)await sqlCleanup(driver,user,ideaId,rollbackIdeaId,fixtureKeys);
    }finally{await driver.close();}
  }
}

async function sqlCleanup(driver,owner,first,second,objectKeys){
  const client=query(driver);
  const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  await sql`DELETE FROM fam_idea_images WHERE idea_id IN (${first},${second});`;
  for(const key of objectKeys)await sql`DELETE FROM fam_pending_media WHERE object_key = ${key} AND user_id = ${owner};`;
  await sql`DELETE FROM fam_ideas WHERE id IN (${first},${second});`;
  await sql`DELETE FROM fam_user_profiles WHERE issuer = 'https://synthetic.invalid' AND subject = ${owner} AND user_id = ${owner};`;
}

run().catch(error=>{console.error(error);process.exitCode=1;});
