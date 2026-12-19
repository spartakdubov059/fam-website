import { createHash } from 'node:crypto';
import { mapLegacyNotificationReads } from './notification-read-migration.mjs';

const FIELDS=Object.freeze(['user_id','notification_key','read_at']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const SQL=`SELECT user_id,notification_key,
  to_char(read_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS read_at
  FROM public.notification_reads
  WHERE ($1::uuid IS NULL OR (user_id,notification_key) > ($1::uuid,$2::text))
  ORDER BY user_id ASC,notification_key ASC LIMIT $3`;
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const validSnapshot=value=>exact(value,['ok','rows','sourceDigest','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.rows)&&[value.sourceDigest,value.snapshotDigest]
    .every(item=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item))
  &&value.sourceDigest===digest('fam-ru-public-notification-reads-v1',value.rows)
  &&value.snapshotDigest===digest('fam-ru-notification-reads-snapshot-v1',value.rows);

async function readPages(query,{pageSize,maxRows}){
  const rows=[];let afterUser=null,afterKey=null;
  for(;;){
    let result;
    try{result=await query(SQL,[afterUser,afterKey,pageSize]);}catch{throw sourceError('NOTIFICATION_READ_SOURCE_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('NOTIFICATION_READ_SOURCE_PAGE_INVALID');
    if(rows.length+result.rows.length>maxRows)throw sourceError('NOTIFICATION_READ_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,FIELDS)||typeof row.user_id!=='string'||typeof row.notification_key!=='string'
          ||(afterUser!==null&&(row.user_id<afterUser||(row.user_id===afterUser&&row.notification_key<=afterKey)))
          ||(rows.length&&(row.user_id<rows.at(-1).user_id
            ||(row.user_id===rows.at(-1).user_id&&row.notification_key<=rows.at(-1).notification_key))))
        throw sourceError('NOTIFICATION_READ_SOURCE_PAGINATION_INVALID');
      rows.push(row);
    }
    afterUser=rows.at(-1).user_id;afterKey=rows.at(-1).notification_key;
    if(result.rows.length<pageSize)break;
  }
  return rows;
}

// Read-only bounded source snapshot. PostgreSQL keys are ordered as the actual
// composite primary key so equal users paginate safely across notification keys.
export function createPostgresNotificationReadSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_NOTIFICATION_READ_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('NOTIFICATION_READ_SOURCE_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const rows=await readPages(client.query.bind(client),{pageSize,maxRows});
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),
        sourceDigest:digest('fam-ru-public-notification-reads-v1',rows),
        snapshotDigest:digest('fam-ru-notification-reads-snapshot-v1',rows)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'NOTIFICATION_READ_SOURCE_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

export async function exportLegacyNotificationReads({snapshotReader,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_NOTIFICATION_READ_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'NOTIFICATION_READ_SOURCE_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'NOTIFICATION_READ_SOURCE_FAILED');
  }catch{return fail('NOTIFICATION_READ_SOURCE_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_NOTIFICATION_READ_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest||first.rows.length!==second.rows.length)
    return fail('NOTIFICATION_READ_SOURCE_CHANGED_DURING_EXPORT');
  const mapping=mapLegacyNotificationReads(second.rows);
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'NOTIFICATION_READ_SOURCE_EXPORTED',source_table:'public.notification_reads',
    row_count:second.rows.length,source_digest:second.sourceDigest,snapshot_digest:second.snapshotDigest,
    mapping,live_import_authorized:false});
}
