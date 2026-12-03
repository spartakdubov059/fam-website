import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { mapLegacyFavorites } from './favorite-migration.mjs';

// Hard-wired to disposable loopback YDB created by fam-ru-ydb-local.yml.
// prepare runs before the schema change; verify runs after migration 42.
const phase=process.argv[2];
if(!['prepare','verify'].includes(phase))throw new TypeError('pass prepare or verify');
const nativeUser='edededed-eded-4ded-8ded-edededed0101';
const nativeListing='edededed-eded-4ded-8ded-edededed0102';
const legacyUser='edededed-eded-4ded-8ded-edededed0103';
const legacyListing='edededed-eded-4ded-8ded-edededed0104';
const legacySourceId='edededed-eded-4ded-8ded-edededed0105';
const createdAt='2026-11-30T12:34:56.123456Z';
const driver=new Driver('grpc://127.0.0.1:2136/local');
let sql;
try{
  await driver.ready();
  const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  if(phase==='prepare'){
    await sql`DELETE FROM fam_favorites WHERE user_id=${nativeUser} AND listing_id=${nativeListing};`;
    await sql`INSERT INTO fam_favorites (user_id,listing_id,created_at)
      VALUES (${nativeUser},${nativeListing},Unwrap(CAST(${createdAt} AS Timestamp)));`;
    const rows=await sql`SELECT created_at=CAST(${createdAt} AS Timestamp) AS exact_timestamp
      FROM fam_favorites WHERE user_id=${nativeUser} AND listing_id=${nativeListing};`;
    assert.deepEqual(rows?.[0],[{exact_timestamp:true}],
      'pre-upgrade RU-native favorite must exist with its original timestamp');
    console.log('YDB_SYNTHETIC_FAVORITE_NULLABILITY_PREPARED: RU-native timestamped favorite exists before ALTER');
  }else{
    try{
      const existing=await sql`SELECT created_at=CAST(${createdAt} AS Timestamp) AS exact_timestamp
        FROM fam_favorites WHERE user_id=${nativeUser} AND listing_id=${nativeListing};`;
      assert.deepEqual(existing?.[0],[{exact_timestamp:true}],
        'ALTER DROP NOT NULL must preserve pre-existing RU-native favorite and timestamp');
      const mapped=mapLegacyFavorites([{id:legacySourceId,user_id:legacyUser,listing_id:legacyListing,created_at:null}],{
        profiles:[{user_id:legacyUser}],listings:[{listing_id:legacyListing}],
      });
      assert.equal(mapped.ok,true,JSON.stringify(mapped));
      const row=mapped.rows[0];
      await sql`INSERT INTO fam_favorites (user_id,listing_id,legacy_source_id,created_at)
        VALUES (${row.user_id},${row.listing_id},${row.legacy_source_id},CAST(${null} AS Timestamp?));`;
      const migrated=await sql`SELECT legacy_source_id,created_at IS NULL AS timestamp_is_null
        FROM fam_favorites WHERE user_id=${legacyUser} AND listing_id=${legacyListing};`;
      assert.deepEqual(migrated?.[0],[{legacy_source_id:legacySourceId,timestamp_is_null:true}],
        'legacy favorite must retain source ID and unknown timestamp');
      console.log('YDB_SYNTHETIC_FAVORITE_NULLABILITY_UPGRADE_PASS: existing row preserved and source NULL round-tripped');
    }finally{
      await sql`DELETE FROM fam_favorites WHERE user_id=${legacyUser} AND listing_id=${legacyListing};`;
      await sql`DELETE FROM fam_favorites WHERE user_id=${nativeUser} AND listing_id=${nativeListing};`;
    }
  }
}finally{await driver.close();}
