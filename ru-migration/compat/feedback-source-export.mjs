import { createHash } from 'node:crypto';
import { mapLegacyFeedback } from './feedback-migration.mjs';

const FIELDS=Object.freeze(['id','event_id','user_id','stars','text','created_at']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const SQL=`SELECT id,event_id,user_id,stars,text,
  CASE WHEN created_at IS NULL THEN NULL ELSE to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS created_at
  FROM public.feedbacks WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const validSnapshot=value=>exact(value,['ok','feedbacks','sourceDigest','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.feedbacks)&&[value.sourceDigest,value.snapshotDigest]
    .every(item=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item))
  &&value.sourceDigest===digest('fam-ru-public-feedbacks-v1',value.feedbacks)
  &&value.snapshotDigest===digest('fam-ru-feedbacks-snapshot-v1',value.feedbacks);
export const legacyFeedbackReviewDigest=row=>{
  if(!exact(row,FIELDS))throw new TypeError('invalid legacy feedback row');
  return createHash('sha256').update(JSON.stringify(FIELDS.map(field=>[field,row[field]]))).digest('hex');
};

async function readPages(query,{pageSize,maxRows}){
  const feedbacks=[];let after=null;
  for(;;){
    let result;
    try{result=await query(SQL,[after,pageSize]);}catch{throw sourceError('FEEDBACK_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('FEEDBACK_SOURCE_PAGE_INVALID');
    if(feedbacks.length+result.rows.length>maxRows)throw sourceError('FEEDBACK_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,FIELDS)||typeof row.id!=='string'||(after!==null&&row.id<=after)
          ||(feedbacks.length&&row.id<=feedbacks.at(-1).id))throw sourceError('FEEDBACK_SOURCE_PAGINATION_INVALID');
      feedbacks.push(row);
    }
    after=feedbacks.at(-1).id;
    if(result.rows.length<pageSize)break;
  }
  return feedbacks;
}

// Read-only bounded snapshot. Feedback export is still subject to the separate
// retention/legal review and per-row content review; this module grants neither.
export function createPostgresFeedbackSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_FEEDBACK_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('FEEDBACK_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const feedbacks=await readPages(client.query.bind(client),{pageSize,maxRows});
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,feedbacks:Object.freeze(feedbacks),
        sourceDigest:digest('fam-ru-public-feedbacks-v1',feedbacks),
        snapshotDigest:digest('fam-ru-feedbacks-snapshot-v1',feedbacks)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'FEEDBACK_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

// Requires a digest-bound approved review for each feedback row. Approval here
// is only a data-quality gate, never a legal opinion or release permission.
export async function exportLegacyFeedback({snapshotReader,profiles,listings,reviewManifest,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(profiles)||!Array.isArray(listings)
      ||(reviewManifest!==undefined&&!Array.isArray(reviewManifest))||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_FEEDBACK_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'FEEDBACK_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'FEEDBACK_SOURCE_READ_FAILED');
  }catch{return fail('FEEDBACK_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_FEEDBACK_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest||first.feedbacks.length!==second.feedbacks.length)
    return fail('FEEDBACK_SOURCE_CHANGED_DURING_EXPORT');
  const manifest=reviewManifest??[];
  const reviewById=new Map();
  for(const entry of manifest){
    if(!exact(entry,['source_id','source_sha256','decision'])||typeof entry.source_id!=='string'
        ||typeof entry.source_sha256!=='string'||!/^[a-f0-9]{64}$/.test(entry.source_sha256)
        ||entry.decision!=='approved'||reviewById.has(entry.source_id))return fail('INVALID_FEEDBACK_REVIEW_MANIFEST');
    reviewById.set(entry.source_id,entry.source_sha256);
  }
  if(reviewById.size!==second.feedbacks.length)return fail('FEEDBACK_REVIEW_REQUIRED');
  for(const row of second.feedbacks){
    if(reviewById.get(row.id)!==legacyFeedbackReviewDigest(row))return fail('FEEDBACK_REVIEW_CONTENT_MISMATCH');
  }
  const mapping=mapLegacyFeedback(second.feedbacks,{profiles,listings});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'FEEDBACK_SOURCE_EXPORTED',source_table:'public.feedbacks',
    row_count:second.feedbacks.length,source_digest:second.sourceDigest,snapshot_digest:second.snapshotDigest,
    mapping,live_import_authorized:false});
}
