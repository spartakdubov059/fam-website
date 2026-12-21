import {createHash} from 'node:crypto';
import {reconcileLegacyIdeaQueue} from './idea-queue-reconciliation.mjs';

const fields=['id','idea_id','user_id','school_id','image_path','status','attempts','next_attempt_at',
  'locked_until','last_reason_code','last_reason','created_at','updated_at'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const digest=rows=>createHash('sha256').update(JSON.stringify(['fam-ru-idea-queue-snapshot-v1',rows])).digest('hex');
const time=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const sql=`SELECT id,idea_id,user_id,school_id,image_path,status,attempts,${time('next_attempt_at')} AS next_attempt_at,
  ${time('locked_until')} AS locked_until,last_reason_code,last_reason,
  ${time('created_at')} AS created_at,${time('updated_at')} AS updated_at
  FROM private.idea_image_moderation_queue WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});

export function createPostgresIdeaQueueReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=30000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>30000)return fail('INVALID_IDEA_QUEUE_CONFIG');
    let client,begun=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      const rows=[];let after=null;
      for(;;){
        const page=await client.query(sql,[after,pageSize]);
        if(!Array.isArray(page?.rows)||page.rows.length>pageSize||rows.length+page.rows.length>maxRows)throw Error();
        for(const row of page.rows){
          if(!exact(row,fields)||!uuid.test(row.id)||(after!==null&&row.id<=after)
            ||(rows.length&&row.id<=rows.at(-1).id))throw Error();
          rows.push(row);
        }
        if(page.rows.length<pageSize)break;
        after=rows.at(-1).id;
      }
      await client.query('COMMIT');begun=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),snapshotDigest:digest(rows)});
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('IDEA_QUEUE_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{}}
  }});
}

// Pass the ideas and media from the same coordinated source snapshot.
// This exports reconciliation receipts only and never replays old worker state.
export async function exportLegacyIdeaQueue({snapshotReader,ideas,mediaPlan,decisions,pageSize=100,maxRows=30000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function')return fail('INVALID_IDEA_QUEUE_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'IDEA_QUEUE_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'IDEA_QUEUE_SOURCE_READ_FAILED');
  }catch{return fail('IDEA_QUEUE_SOURCE_READ_FAILED');}
  for(const snapshot of [first,second])if(!Array.isArray(snapshot.rows)||snapshot.snapshotDigest!==digest(snapshot.rows))
    return fail('INVALID_IDEA_QUEUE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('IDEA_QUEUE_SOURCE_CHANGED');
  const mapping=reconcileLegacyIdeaQueue(second.rows,{ideas,mediaPlan,decisions});
  if(!mapping.ok)return mapping;
  return Object.freeze({ok:true,code:'IDEA_QUEUE_SOURCE_EXPORTED',source_table:'private.idea_image_moderation_queue',
    source_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
