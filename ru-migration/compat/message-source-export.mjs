import { createHash } from 'node:crypto';
import { mapLegacyMessages } from './message-migration.mjs';

const FIELDS=Object.freeze(['id','sender_id','receiver_id','listing_id','body','is_read','created_at']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const SQL=`SELECT id,sender_id,receiver_id,listing_id,body,is_read,
  CASE WHEN created_at IS NULL THEN NULL ELSE to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS created_at
  FROM public.messages WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const validSnapshot=value=>exact(value,['ok','messages','sourceDigest','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.messages)&&[value.sourceDigest,value.snapshotDigest]
    .every(item=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item))
  &&value.sourceDigest===digest('fam-ru-public-messages-v1',value.messages)
  &&value.snapshotDigest===digest('fam-ru-messages-snapshot-v1',value.messages);

async function readPages(query,{pageSize,maxRows}){
  const messages=[];let after=null;
  for(;;){
    let result;
    try{result=await query(SQL,[after,pageSize]);}catch{throw sourceError('MESSAGE_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('MESSAGE_SOURCE_PAGE_INVALID');
    if(messages.length+result.rows.length>maxRows)throw sourceError('MESSAGE_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,FIELDS)||typeof row.id!=='string'||(after!==null&&row.id<=after)
          ||(messages.length&&row.id<=messages.at(-1).id))throw sourceError('MESSAGE_SOURCE_PAGINATION_INVALID');
      messages.push(row);
    }
    after=messages.at(-1).id;
    if(result.rows.length<pageSize)break;
  }
  return messages;
}

// Read-only bounded source snapshot. It does not expose connection credentials
// or import authority; the caller must provide a read-only PostgreSQL pool.
export function createPostgresMessageSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_MESSAGE_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('MESSAGE_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const messages=await readPages(client.query.bind(client),{pageSize,maxRows});
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,messages:Object.freeze(messages),
        sourceDigest:digest('fam-ru-public-messages-v1',messages),
        snapshotDigest:digest('fam-ru-messages-snapshot-v1',messages)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'MESSAGE_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  },async verifyMissingListings(ids){
    if(!Array.isArray(ids)||!ids.length||ids.length>10000||new Set(ids).size!==ids.length
      ||ids.some(id=>typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))
      return fail('INVALID_MISSING_LISTING_CHECK');
    let client,begun=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      await client.query('SET LOCAL row_security = off');
      for(let offset=0;offset<ids.length;offset+=500){
        const result=await client.query('SELECT id FROM public.listings WHERE id = ANY($1::uuid[]) LIMIT 1',[ids.slice(offset,offset+500)]);
        if(!Array.isArray(result?.rows)||result.rows.length>1)throw Error('invalid listing lookup');
        if(result.rows.length){await client.query('ROLLBACK');begun=false;return fail('HISTORICAL_LISTING_STILL_EXISTS');}
      }
      await client.query('COMMIT');begun=false;
      return {ok:true,live_import_authorized:false};
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('HISTORICAL_LISTING_CHECK_FAILED');
    }finally{try{client?.release?.();}catch{}}
  }});
}

// Message bodies require a separate exact-row human review manifest. Missing
// or stale decisions fail closed; this helper does not establish reviewer authority.
export async function exportLegacyMessages({snapshotReader,profiles,listings,reviewManifest,orphanListingReviews=[],pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(profiles)||!Array.isArray(listings)
      ||(reviewManifest!==undefined&&!Array.isArray(reviewManifest))||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_MESSAGE_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'MESSAGE_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'MESSAGE_SOURCE_READ_FAILED');
  }catch{return fail('MESSAGE_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_MESSAGE_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest||first.messages.length!==second.messages.length)
    return fail('MESSAGE_SOURCE_CHANGED_DURING_EXPORT');
  const mapping=mapLegacyMessages(second.messages,{profiles,listings,reviewManifest:reviewManifest??[],orphanListingReviews});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  if(mapping.orphan_listing_references?.length){
    if(typeof snapshotReader.verifyMissingListings!=='function')return fail('HISTORICAL_LISTING_CHECK_REQUIRED');
    try{
      const ids=[...new Set(mapping.orphan_listing_references.map(row=>row.listing_id))];
      const check=await snapshotReader.verifyMissingListings(ids);
      if(!check?.ok||check.live_import_authorized!==false)return fail(check?.code??'HISTORICAL_LISTING_CHECK_FAILED');
    }catch{return fail('HISTORICAL_LISTING_CHECK_FAILED');}
  }
  return Object.freeze({ok:true,code:'MESSAGE_SOURCE_EXPORTED',source_table:'public.messages',
    row_count:second.messages.length,source_digest:second.sourceDigest,snapshot_digest:second.snapshotDigest,
    mapping,live_import_authorized:false});
}
