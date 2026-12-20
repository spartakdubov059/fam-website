import {createHash} from 'node:crypto';
import {mapLegacyAvatarQueueWithMedia} from './avatar-review-migration.mjs';

const fields=['id','user_id','image_path','status','attempts','next_attempt_at','locked_until',
  'last_reason_code','last_reason','created_at','updated_at'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(rows,profiles)=>createHash('sha256')
  .update(JSON.stringify(['fam-ru-avatar-queue-source-v1',rows,profiles])).digest('hex');
const time=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const sql=`SELECT id,user_id,image_path,status,attempts,${time('next_attempt_at')} AS next_attempt_at,
  ${time('locked_until')} AS locked_until,last_reason_code,last_reason,
  ${time('created_at')} AS created_at,${time('updated_at')} AS updated_at
  FROM private.avatar_image_moderation_queue
  WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;

// Private snapshots contain source paths and moderation reasons. Keep them
// inside the authorized process. The reader never writes or approves images.
export function createPostgresAvatarQueueReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_AVATAR_SOURCE_CONFIG');
    let client,begun=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      const rows=[];let after=null;
      for(;;){
        const page=await client.query(sql,[after,pageSize]);
        if(!Array.isArray(page?.rows)||page.rows.length>pageSize||rows.length+page.rows.length>maxRows)throw Error();
        for(const row of page.rows){
          if(!exact(row,fields)||!uuid.test(row.id)||!uuid.test(row.user_id)
            ||(after!==null&&row.id<=after)||(rows.length&&row.id<=rows.at(-1).id))throw Error();
          rows.push(row);
        }
        if(page.rows.length<pageSize)break;
        after=rows.at(-1).id;
      }
      const ids=[...new Set(rows.map(row=>row.user_id))].sort();
      const profiles=ids.length?(await client.query(
        'SELECT id,school_id,pending_avatar_request_id FROM public.profiles WHERE id=ANY($1::uuid[]) ORDER BY id ASC',[ids])).rows:[];
      if(!Array.isArray(profiles)||profiles.length!==ids.length||profiles.some((p,i)=>
        !exact(p,['id','school_id','pending_avatar_request_id'])||p.id!==ids[i]))throw Error();
      await client.query('COMMIT');begun=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),profiles:Object.freeze(profiles),snapshotDigest:digest(rows,profiles)});
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('AVATAR_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{}}
  }});
}

export async function exportLegacyAvatarQueue({snapshotReader,reviewManifest,emptyDisposition,readSourceObject,mediaStore,
  pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function')return fail('INVALID_AVATAR_SOURCE_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'AVATAR_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'AVATAR_SOURCE_READ_FAILED');
  }catch{return fail('AVATAR_SOURCE_READ_FAILED');}
  for(const snapshot of [first,second]){
    if(!Array.isArray(snapshot.rows)||!Array.isArray(snapshot.profiles)
      ||snapshot.snapshotDigest!==digest(snapshot.rows,snapshot.profiles))return fail('INVALID_AVATAR_SOURCE_SNAPSHOT');
  }
  if(first.snapshotDigest!==second.snapshotDigest)return fail('AVATAR_SOURCE_CHANGED_DURING_EXPORT');
  if(!second.rows.length){
    // An empty source is a reviewed disposition, never an inferred successful
    // media import. Bind the decision to the exact snapshot and reviewer.
    if(!exact(emptyDisposition,['source_digest','reviewed_by','disposition'])
        ||emptyDisposition.source_digest!==second.snapshotDigest||!uuid.test(emptyDisposition.reviewed_by)
        ||emptyDisposition.disposition!=='no_rows_verified'||!Array.isArray(reviewManifest)||reviewManifest.length)
      return fail('EMPTY_AVATAR_SOURCE_REQUIRES_DISPOSITION');
    return Object.freeze({ok:true,code:'AVATAR_QUEUE_EMPTY_REVIEWED',
      source_tables:Object.freeze(['private.avatar_image_moderation_queue']),source_digest:second.snapshotDigest,
      disposition:'no_rows_verified',reviewed_by:emptyDisposition.reviewed_by,live_import_authorized:false});
  }
  const mapped=await mapLegacyAvatarQueueWithMedia(second.rows,{profiles:second.profiles,reviewManifest,readSourceObject,mediaStore});
  if(!mapped.ok)return mapped;
  return Object.freeze({ok:true,code:'AVATAR_QUEUE_SOURCE_EXPORTED',mapping:mapped,
    source_tables:Object.freeze(['private.avatar_image_moderation_queue']),
    source_digest:second.snapshotDigest,live_import_authorized:false});
}
