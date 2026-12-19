import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportLegacyFavorites} from './favorite-source-export.mjs';
import {mapLegacyFavorites} from './favorite-migration.mjs';
import {createFavoriteYdbImporter} from './favorite-ydb-import.mjs';

const issuer='https://synthetic-favorite.invalid',school='lyceum_3';
const users=['edededed-eded-4ded-8ded-edededed0101','edededed-eded-4ded-8ded-edededed0103'];
const listings=['edededed-eded-4ded-8ded-edededed0102','edededed-eded-4ded-8ded-edededed0104'];
const sourceIds=['edededed-eded-4ded-8ded-edededed0105','edededed-eded-4ded-8ded-edededed0106'];
const createdAt=['2026-11-30T12:34:56.123456Z',null];
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const driver=new Driver('grpc://127.0.0.1:2136/local');
let sql,connected=false;
try{
  await driver.ready();connected=true;
  const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  sql.begin=client.begin.bind(client);
  await sql.begin(async tx=>{
    for(let i=0;i<users.length;i++){
      await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
        VALUES (${issuer},${users[i]},${users[i]},${school},'student',true);`;
      await tx`INSERT INTO fam_listings
        (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
        VALUES (${listings[i]},${users[i]},${school},'Synthetic favorite listing','Synthetic favorite description','Учёба','Бесплатно',false,'','','',
          Unwrap(CAST(0 AS Uint32)),'','none','active',Unwrap(CAST('2026-11-30T12:00:00Z' AS Timestamp)));`;
    }
  });
  const sourceRows=users.map((user_id,index)=>({id:sourceIds[index],user_id,listing_id:listings[index],created_at:createdAt[index]}));
  const snapshot={ok:true,favorites:sourceRows,sourceDigest:digest('fam-ru-public-favorites-v1',sourceRows),
    snapshotDigest:digest('fam-ru-favorites-snapshot-v1',sourceRows)};
  const exported=await exportLegacyFavorites({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}},
    profiles:users.map(user_id=>({user_id})),listings:listings.map(listing_id=>({listing_id}))});
  assert.equal(exported.ok,true,JSON.stringify(exported));
  assert.equal(exported.source_table,'public.favorites');
  assert.equal(exported.live_import_authorized,false);
  const mapped=exported.mapping;
  assert.equal(mapped.ok,true,JSON.stringify(mapped));
  assert.equal(mapped.live_import_authorized,false);
  const importer=createFavoriteYdbImporter(sql);
  assert.deepEqual(await importer.importBatch(mapped),{
    ok:true,code:'FAVORITE_BATCH_IMPORTED',inserted:2,unchanged:0,live_import_authorized:false,
  });
  assert.deepEqual(await importer.importBatch(mapped),{
    ok:true,code:'FAVORITE_BATCH_IMPORTED',inserted:0,unchanged:2,live_import_authorized:false,
  });
  for(let i=0;i<users.length;i++){
    const timeCheck=createdAt[i]===null
      ?await sql`SELECT legacy_source_id,created_at IS NULL AS timestamp_is_null FROM fam_favorites
        WHERE user_id=${users[i]} AND listing_id=${listings[i]};`
      :await sql`SELECT legacy_source_id,created_at=CAST(${createdAt[i]} AS Timestamp) AS exact_timestamp FROM fam_favorites
        WHERE user_id=${users[i]} AND listing_id=${listings[i]};`;
    assert.equal(timeCheck?.[0]?.length,1);
    assert.equal(timeCheck[0][0].legacy_source_id,sourceIds[i]);
    assert.equal(createdAt[i]===null?timeCheck[0][0].timestamp_is_null:timeCheck[0][0].exact_timestamp,true);
  }
  const conflictRows=mapLegacyFavorites([{...sourceRows[0],id:'edededed-eded-4ded-8ded-edededed0110'}],{
    profiles:[{user_id:users[0]}],listings:[{listing_id:listings[0]}],
  });
  assert.equal((await importer.importBatch(conflictRows)).code,'FAVORITE_TARGET_CONFLICT');
  const missingUser='edededed-eded-4ded-8ded-edededed0111';
  const missingUserPlan=mapLegacyFavorites([{...sourceRows[0],user_id:missingUser,id:'edededed-eded-4ded-8ded-edededed0112'}],{
    profiles:[{user_id:missingUser}],listings:[{listing_id:listings[0]}],
  });
  assert.equal((await importer.importBatch(missingUserPlan)).code,'FAVORITE_TARGET_USER_MISSING_OR_AMBIGUOUS');
  console.log('YDB_SYNTHETIC_FAVORITE_IMPORT_PASS: source IDs and exact nullable timestamps preserved, exact replay accepted, conflicts and missing target links refused');
}finally{
  try{
    if(connected)await sql.begin(async tx=>{
      for(let i=0;i<users.length;i++){
        await tx`DELETE FROM fam_favorites WHERE user_id=${users[i]} AND listing_id=${listings[i]};`;
        await tx`DELETE FROM fam_listings WHERE id=${listings[i]};`;
        await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${users[i]};`;
      }
    });
  }finally{await driver.close();}
}
