import { createHash } from 'node:crypto';
import { mapLegacyFavorites } from './favorite-migration.mjs';

const FIELDS=Object.freeze(['id','user_id','listing_id','created_at']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const SQL=`SELECT id,user_id,listing_id,
  CASE WHEN created_at IS NULL THEN NULL ELSE to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS created_at
  FROM public.favorites WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const validSnapshot=value=>exact(value,['ok','favorites','sourceDigest','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.favorites)&&[value.sourceDigest,value.snapshotDigest]
    .every(item=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item))
  &&value.sourceDigest===digest('fam-ru-public-favorites-v1',value.favorites)
  &&value.snapshotDigest===digest('fam-ru-favorites-snapshot-v1',value.favorites);

async function readPages(query,{pageSize,maxRows}){
  const favorites=[];let after=null;
  for(;;){
    let result;
    try{result=await query(SQL,[after,pageSize]);}catch{throw sourceError('FAVORITE_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('FAVORITE_SOURCE_PAGE_INVALID');
    if(favorites.length+result.rows.length>maxRows)throw sourceError('FAVORITE_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,FIELDS)||typeof row.id!=='string'||(after!==null&&row.id<=after)
          ||(favorites.length&&row.id<=favorites.at(-1).id))throw sourceError('FAVORITE_SOURCE_PAGINATION_INVALID');
      favorites.push(row);
    }
    after=favorites.at(-1).id;
    if(result.rows.length<pageSize)break;
  }
  return favorites;
}

// Read-only bounded snapshot adapter for public.favorites. The caller supplies
// a PostgreSQL pool configured with read-only credentials.
export function createPostgresFavoriteSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_FAVORITE_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('FAVORITE_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const favorites=await readPages(client.query.bind(client),{pageSize,maxRows});
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,favorites:Object.freeze(favorites),
        sourceDigest:digest('fam-ru-public-favorites-v1',favorites),
        snapshotDigest:digest('fam-ru-favorites-snapshot-v1',favorites)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'FAVORITE_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

// Maps a stable source snapshot against explicitly supplied profile/listing
// catalogs; unresolved nullable links fail closed in the mapper.
export async function exportLegacyFavorites({snapshotReader,profiles,listings,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(profiles)||!Array.isArray(listings)
      ||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_FAVORITE_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'FAVORITE_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'FAVORITE_SOURCE_READ_FAILED');
  }catch{return fail('FAVORITE_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_FAVORITE_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest||first.favorites.length!==second.favorites.length)
    return fail('FAVORITE_SOURCE_CHANGED_DURING_EXPORT');
  const mapping=mapLegacyFavorites(second.favorites,{profiles,listings});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'FAVORITE_SOURCE_EXPORTED',source_table:'public.favorites',
    row_count:second.favorites.length,source_digest:second.sourceDigest,snapshot_digest:second.snapshotDigest,
    mapping,live_import_authorized:false});
}
