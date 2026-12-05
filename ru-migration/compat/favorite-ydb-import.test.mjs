import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createFavoriteYdbImporter,toYdbFavoriteTimestamp} from './favorite-ydb-import.mjs';

const user='edededed-eded-4ded-8ded-edededed0101';
const listing='edededed-eded-4ded-8ded-edededed0102';
const source='edededed-eded-4ded-8ded-edededed0103';
const stamp='2026-11-30T12:34:56.123456Z';
const plan=(rows=[{user_id:user,listing_id:listing,legacy_source_id:source,created_at:stamp}])=>({
  ok:true,code:'FAVORITE_MAPPING_READY',rows,live_import_authorized:false,
});

function fixture(){
  const profiles=new Set([user]),listings=new Set([listing]),favorites=new Map();let begins=0;
  const key=(a,b)=>JSON.stringify([a,b]);
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    begins++;
    const snapshot=new Map([...favorites].map(([k,v])=>[k,{...v}]));
    const tx=(strings,...values)=>{
      const statement=strings.join('?');
      if(statement.includes('SELECT user_id FROM fam_user_profiles')){
        const [id]=values;return Promise.resolve([profiles.has(id)?[{user_id:id}]:[]]);
      }
      if(statement.includes('SELECT id FROM fam_listings')){
        const [id]=values;return Promise.resolve([listings.has(id)?[{id}]:[]]);
      }
      if(statement.includes('SELECT legacy_source_id FROM fam_favorites')&&statement.includes('WHERE user_id')){
        const [u,l]=values;const row=favorites.get(key(u,l));return Promise.resolve([row?[{legacy_source_id:row.legacy_source_id}]:[]]);
      }
      if(statement.includes('SELECT user_id,listing_id FROM fam_favorites')){
        const [id]=values;return Promise.resolve([[...favorites.values()].filter(row=>row.legacy_source_id===id)
          .map(({user_id,listing_id})=>({user_id,listing_id}))]);
      }
      if(statement.includes('SELECT legacy_source_id =')){
        const [sourceId,...tail]=values;
        const hasTimestampParameter=statement.includes('created_at = CAST(? AS Timestamp)');
        const [targetTime,u,l]=hasTimestampParameter?tail:[undefined,...tail];
        const row=favorites.get(key(u,l));
        if(!row)return Promise.resolve([[]]);
        if(statement.includes('created_at IS NULL AS exact_timestamp')){
          return Promise.resolve([[{exact_source:row.legacy_source_id===sourceId,
            exact_null_timestamp:row.created_at===null,exact_timestamp:row.created_at===null}]]);
        }
        return Promise.resolve([[{exact_source:row.legacy_source_id===sourceId,
          exact_null_timestamp:row.created_at!==null,exact_timestamp:row.created_at===targetTime}]]);
      }
      if(statement.includes('INSERT INTO fam_favorites')){
        const [u,l,sourceId,targetTime]=values;
        favorites.set(key(u,l),{user_id:u,listing_id:l,legacy_source_id:sourceId,created_at:targetTime??null});
        return Promise.resolve([[]]);
      }
      throw new Error('unexpected synthetic query: '+statement);
    };
    try{return await callback(tx);}catch(cause){favorites.clear();for(const [k,v] of snapshot)favorites.set(k,v);
      throw new Error('Transaction failed.',{cause});}
  };
  return {sql,profiles,listings,favorites,begins};
}

test('rejects unauthorized, malformed, duplicate and empty plans before opening YDB transaction',async()=>{
  const f=fixture(),importer=createFavoriteYdbImporter(f.sql);
  assert.equal((await importer.importBatch({...plan(),live_import_authorized:true})).code,'INVALID_FAVORITE_IMPORT_PLAN');
  assert.equal((await importer.importBatch({...plan(),rows:[]})).code,'EMPTY_FAVORITE_IMPORT');
  assert.equal((await importer.importBatch(plan([{...plan().rows[0],created_at:'2026-02-30T00:00:00Z'}]))).code,'INVALID_FAVORITE_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([plan().rows[0],plan().rows[0]]))).code,'DUPLICATE_FAVORITE_IMPORT_ROW');
  assert.equal(f.begins,0);
});

test('preserves PostgreSQL microseconds and normalizes timezone offsets',()=>{
  assert.equal(toYdbFavoriteTimestamp(stamp),stamp);
  assert.equal(toYdbFavoriteTimestamp('2026-11-30T15:34:56.654321+03:00'),'2026-11-30T12:34:56.654321Z');
  assert.equal(toYdbFavoriteTimestamp('2026-11-30T12:34:56.1Z'),'2026-11-30T12:34:56.100000Z');
  assert.equal(toYdbFavoriteTimestamp(null),null);
});

test('imports original source ID and exact timestamp and accepts only exact replay',async()=>{
  const f=fixture(),importer=createFavoriteYdbImporter(f.sql);
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'FAVORITE_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
  assert.deepEqual(f.favorites.get(JSON.stringify([user,listing])),{user_id:user,listing_id:listing,legacy_source_id:source,created_at:stamp});
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'FAVORITE_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
});

test('preserves a null legacy timestamp without inventing a date',async()=>{
  const f=fixture(),importer=createFavoriteYdbImporter(f.sql),row={...plan().rows[0],created_at:null};
  assert.equal((await importer.importBatch(plan([row]))).inserted,1);
  assert.equal(f.favorites.get(JSON.stringify([user,listing])).created_at,null);
});

test('source ID conflict rolls back earlier rows in the same batch',async()=>{
  const f=fixture(),importer=createFavoriteYdbImporter(f.sql);
  const otherUser='edededed-eded-4ded-8ded-edededed0201',otherListing='edededed-eded-4ded-8ded-edededed0202';
  const occupiedUser='edededed-eded-4ded-8ded-edededed0301',occupiedListing='edededed-eded-4ded-8ded-edededed0302';
  f.profiles.add(otherUser);f.listings.add(otherListing);
  const conflictSource='edededed-eded-4ded-8ded-edededed0203';
  f.favorites.set(JSON.stringify([occupiedUser,occupiedListing]),{user_id:occupiedUser,listing_id:occupiedListing,legacy_source_id:conflictSource,created_at:null});
  const second={user_id:otherUser,listing_id:otherListing,legacy_source_id:conflictSource,created_at:stamp};
  const result=await importer.importBatch(plan([plan().rows[0],second]));
  assert.equal(result.code,'FAVORITE_SOURCE_ID_CONFLICT');
  assert.equal(f.favorites.has(JSON.stringify([user,listing])),false,'first insert was rolled back');
});

test('missing user or listing blocks target writes',async()=>{
  const f=fixture(),importer=createFavoriteYdbImporter(f.sql);
  const missingUser={...plan().rows[0],user_id:'edededed-eded-4ded-8ded-edededed0991'};
  assert.equal((await importer.importBatch(plan([missingUser]))).code,'FAVORITE_TARGET_USER_MISSING_OR_AMBIGUOUS');
  const missingListing={...plan().rows[0],listing_id:'edededed-eded-4ded-8ded-edededed0992'};
  assert.equal((await importer.importBatch(plan([missingListing]))).code,'FAVORITE_TARGET_LISTING_MISSING_OR_AMBIGUOUS');
  assert.equal(f.favorites.size,0);
});

test('pinned CI runs importer unit tests and the YDB rehearsal after nullable schema migrations',()=>{
  const sdk=readFileSync(new URL('../../.github/workflows/fam-ru-sdk-compat.yml',import.meta.url),'utf8');
  const ydb=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  const compatPackage=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8'));
  assert.equal(compatPackage.scripts.test,'node --test *.test.mjs');
  assert.match(sdk,/npm test --prefix ru-migration\/compat/);
  const schema=ydb.indexOf('42_favorite_nullable_source_timestamp.yql');
  const integration=ydb.indexOf('integration-synthetic-favorite-import.mjs');
  assert.ok(schema>=0&&integration>schema,'the target schema upgrade must run before the actual YDB import rehearsal');
});
