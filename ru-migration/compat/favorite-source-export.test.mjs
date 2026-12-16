import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresFavoriteSnapshotReader, exportLegacyFavorites } from './favorite-source-export.mjs';

const user='12345678-1234-4234-8234-123456789abc';
const listing='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const favorite=(id,created_at='2026-12-01T10:00:00Z')=>({id,user_id:user,listing_id:listing,created_at});
function source(rows,{mutateOnSecond=false,failRead=false}={}){
  let count=0,current=null;const log=[],queries=[];
  const pool={log,queries,async connect(){return{async query(sql,params=[]){
    log.push(sql);
    if(sql.startsWith('BEGIN TRANSACTION')){count++;current=structuredClone(rows);
      if(mutateOnSecond&&count===2)current[0].created_at='2026-12-01T10:00:01Z';return{rows:[]};}
    if(sql==='COMMIT'||sql==='ROLLBACK'){current=null;return{rows:[]};}
    queries.push({sql,params});if(failRead)throw Error('synthetic read failure');
    assert.ok(current);const[after,limit]=params;
    return{rows:current.filter(row=>after===null||row.id>after).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,limit)};
  },release(){log.push('RELEASE');}};}};
  pool.reader=createPostgresFavoriteSnapshotReader(pool);return pool;
}
const catalogs={profiles:[{user_id:user}],listings:[{listing_id:listing}]};

test('reads favorite pages in one bounded read-only repeatable-read snapshot and preserves null timestamps',async()=>{
  const pool=source([favorite('12345678-1234-4234-8234-123456789001'),favorite('12345678-1234-4234-8234-123456789002',null)]);
  const snapshot=await pool.reader.readSnapshot({pageSize:1,maxRows:4});
  assert.equal(snapshot.ok,true);assert.equal(snapshot.favorites.length,2);
  assert.equal(snapshot.favorites[1].created_at,null);
  assert.equal(pool.log[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.ok(pool.queries.every(item=>item.sql.includes('FROM public.favorites')));
  assert.match(pool.queries[0].sql,/CASE WHEN created_at IS NULL THEN NULL/);
  assert.equal(pool.log.at(-2),'COMMIT');assert.equal(pool.log.at(-1),'RELEASE');
});

test('exports mapped favorites only from two unchanged source snapshots',async()=>{
  const pool=source([favorite('12345678-1234-4234-8234-123456789001',null)]);
  const result=await exportLegacyFavorites({snapshotReader:pool.reader,...catalogs});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.source_table,'public.favorites');assert.equal(result.row_count,1);
  assert.equal(result.mapping.rows[0].created_at,null);
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.mapping.live_import_authorized,false);
});

test('rejects changed favorite rows when the reader keeps stale digests',async()=>{
  const original=source([favorite('12345678-1234-4234-8234-123456789001')]).reader;
  const snapshotReader={async readSnapshot(options){
    const snapshot=await original.readSnapshot(options);
    return {...snapshot,favorites:snapshot.favorites.map(item=>({...item,created_at:'2026-12-02T10:00:00Z'}))};
  }};
  assert.equal((await exportLegacyFavorites({snapshotReader,...catalogs})).code,'INVALID_FAVORITE_SOURCE_SNAPSHOT');
});

test('rejects source drift, nullable broken relationships, and read failures',async()=>{
  assert.equal((await exportLegacyFavorites({snapshotReader:source([favorite('12345678-1234-4234-8234-123456789001')],
    {mutateOnSecond:true}).reader,...catalogs})).code,'FAVORITE_SOURCE_CHANGED_DURING_EXPORT');
  assert.equal((await exportLegacyFavorites({snapshotReader:source([favorite('12345678-1234-4234-8234-123456789001')],
    {failRead:true}).reader,...catalogs})).code,'FAVORITE_SOURCE_READ_FAILED');
  assert.equal((await exportLegacyFavorites({snapshotReader:source([favorite('12345678-1234-4234-8234-123456789001')]).reader,
    profiles:[],listings:catalogs.listings})).code,'FAVORITE_LINK_MISMATCH');
  const broken=source([{...favorite('12345678-1234-4234-8234-123456789001'),user_id:null}]);
  assert.equal((await exportLegacyFavorites({snapshotReader:broken.reader,...catalogs})).code,'INVALID_FAVORITE_ROW');
});
