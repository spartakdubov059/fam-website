import { createHash } from 'node:crypto';
import { mapLegacySubmissionQuotas } from './submission-quota-migration.mjs';

const QUOTA_FIELDS=Object.freeze(['user_id','kind','window_started_at','submission_count']);
const MESSAGE_FIELDS=Object.freeze(['user_id','last_sent_at','count_last_minute']);
const PROFILE_FIELDS=Object.freeze(['id','school_id']);
const TIME=column=>`to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const QUOTA_SQL=`SELECT user_id,kind,${TIME('window_started_at')} AS window_started_at,submission_count
  FROM private.content_rate_limits WHERE ($1::uuid IS NULL OR (user_id,kind) > ($1::uuid,$2::text))
  ORDER BY user_id ASC,kind ASC LIMIT $3`;
const MESSAGE_SQL=`SELECT user_id,${TIME('last_sent_at')} AS last_sent_at,count_last_minute
  FROM public.message_limits WHERE ($1::uuid IS NULL OR user_id > $1::uuid)
  ORDER BY user_id ASC LIMIT $2`;
const PROFILE_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest=value=>createHash('sha256').update(JSON.stringify(['fam-ru-submission-quota-snapshot-v1',value])).digest('hex');
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});

async function readUserRows(query,sql,{pageSize,maxRows,fields,label}){
  const rows=[];let after=null;
  for(;;){
    let result;
    try{result=await query(sql,[after,pageSize]);}catch{throw sourceError(`${label}_READ_FAILED`);}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError(`${label}_PAGE_INVALID`);
    if(rows.length+result.rows.length>maxRows)throw sourceError(`${label}_TOO_LARGE`);
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,fields)||typeof row.user_id!=='string'||!UUID.test(row.user_id)
          ||(after!==null&&row.user_id<=after)||(rows.length&&row.user_id<rows.at(-1).user_id))
        throw sourceError(`${label}_PAGINATION_INVALID`);
      rows.push(row);
    }
    after=rows.at(-1).user_id;if(result.rows.length<pageSize)break;
  }
  return rows;
}

async function readQuotaRows(query,{pageSize,maxRows}){
  const rows=[];let afterUser=null,afterKind=null;
  for(;;){
    let result;
    try{result=await query(QUOTA_SQL,[afterUser,afterKind,pageSize]);}catch{throw sourceError('CONTENT_QUOTA_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('CONTENT_QUOTA_SOURCE_PAGE_INVALID');
    if(rows.length+result.rows.length>maxRows)throw sourceError('CONTENT_QUOTA_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      const previous=rows.at(-1);
      if(!exact(row,QUOTA_FIELDS)||typeof row.user_id!=='string'||!UUID.test(row.user_id)
          ||typeof row.kind!=='string'||(afterUser!==null&&(row.user_id<afterUser
            ||(row.user_id===afterUser&&row.kind<=afterKind)))
          ||(previous&&(row.user_id<previous.user_id||(row.user_id===previous.user_id&&row.kind<=previous.kind))))
        throw sourceError('CONTENT_QUOTA_SOURCE_PAGINATION_INVALID');
      rows.push(row);
    }
    afterUser=rows.at(-1).user_id;afterKind=rows.at(-1).kind;if(result.rows.length<pageSize)break;
  }
  return rows;
}

// Read-only bounded snapshot. Only operational counters, timestamps and the
// minimum profile school link needed to validate a verified RU identity are read.
export function createPostgresSubmissionQuotaSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SUBMISSION_QUOTA_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('SUBMISSION_QUOTA_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const sourceRows=await readQuotaRows(client.query.bind(client),{pageSize,maxRows});
      const messageLimitRows=await readUserRows(client.query.bind(client),MESSAGE_SQL,{pageSize,maxRows,fields:MESSAGE_FIELDS,label:'MESSAGE_LIMIT_SOURCE'});
      if(sourceRows.length+messageLimitRows.length>maxRows)throw sourceError('SUBMISSION_QUOTA_SOURCE_TOO_LARGE');
      const ids=[...new Set([...sourceRows,...messageLimitRows].map(row=>row.user_id))].sort();
      let profiles=[];
      if(ids.length){
        const result=await client.query(PROFILE_SQL,[ids]);const expected=new Set(ids);
        if(!Array.isArray(result?.rows)||result.rows.length!==ids.length
            ||result.rows.some((row,index)=>!exact(row,PROFILE_FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
              ||!expected.has(row.id)||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
              ||(index>0&&row.id<=result.rows[index-1].id)))throw sourceError('SUBMISSION_QUOTA_SOURCE_PROFILES_INVALID');
        profiles=result.rows;
      }
      await client.query('COMMIT');inTransaction=false;
      const payload=[sourceRows,messageLimitRows,profiles];
      return Object.freeze({ok:true,sourceRows:Object.freeze(sourceRows),messageLimitRows:Object.freeze(messageLimitRows),
        profiles:Object.freeze(profiles),snapshotDigest:digest(payload)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'SUBMISSION_QUOTA_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

const validSnapshot=value=>exact(value,['ok','sourceRows','messageLimitRows','profiles','snapshotDigest'])
  &&value.ok===true&&Array.isArray(value.sourceRows)&&value.sourceRows.length<=10000
  &&value.sourceRows.every(row=>exact(row,QUOTA_FIELDS))&&Array.isArray(value.messageLimitRows)
  &&value.messageLimitRows.length<=10000&&value.messageLimitRows.every(row=>exact(row,MESSAGE_FIELDS))
  &&Array.isArray(value.profiles)&&value.profiles.length<=20000&&value.profiles.every(row=>exact(row,PROFILE_FIELDS)
    &&typeof row.id==='string'&&UUID.test(row.id)&&typeof row.school_id==='string'&&Boolean(row.school_id.trim())&&row.school_id.length<=128)
  &&value.profiles.every((row,index)=>index===0||row.id>value.profiles[index-1].id)
  &&typeof value.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(value.snapshotDigest)
  &&digest([value.sourceRows,value.messageLimitRows,value.profiles])===value.snapshotDigest;

function prepareIdentityLinks(links,profiles){
  if(!Array.isArray(links)||links.length>20000)return null;
  const schoolBySourceId=new Map(profiles.map(row=>[row.id,row.school_id]));const seenSource=new Set(),seenTarget=new Set();
  const targetBySource=new Map();
  for(const row of links){
    if(!exact(row,['source_user_id','user_id','issuer','subject','school_id'])||!UUID.test(row.source_user_id)
        ||!UUID.test(row.user_id)||typeof row.issuer!=='string'||!row.issuer.trim()||row.issuer.length>512
        ||typeof row.subject!=='string'||!row.subject.trim()||row.subject.length>512
        ||typeof row.school_id!=='string'||schoolBySourceId.get(row.source_user_id)!==row.school_id
        ||seenSource.has(row.source_user_id)||seenTarget.has(row.user_id))return null;
    seenSource.add(row.source_user_id);seenTarget.add(row.user_id);targetBySource.set(row.source_user_id,row.user_id);
  }
  return targetBySource;
}

export async function exportLegacySubmissionQuotas({snapshotReader,linkedProfiles,now=Date.now(),pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SUBMISSION_QUOTA_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});if(!first?.ok)return fail(first?.code??'SUBMISSION_QUOTA_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});if(!second?.ok)return fail(second?.code??'SUBMISSION_QUOTA_SOURCE_READ_FAILED');
  }catch{return fail('SUBMISSION_QUOTA_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_SUBMISSION_QUOTA_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('SUBMISSION_QUOTA_SOURCE_CHANGED_DURING_EXPORT');
  const linked=prepareIdentityLinks(linkedProfiles,second.profiles);
  if(!linked)return fail('SUBMISSION_QUOTA_LINKED_PROFILES_INVALID');
  const sourceIds=new Set([...second.sourceRows,...second.messageLimitRows].map(row=>row.user_id));
  if([...sourceIds].some(id=>!linked.has(id)))return fail('SUBMISSION_QUOTA_UNLINKED_ACCOUNT');
  const sourceRows=second.sourceRows.map(row=>({...row,user_id:linked.get(row.user_id)}));
  const messageLimitRows=second.messageLimitRows.map(row=>({...row,user_id:linked.get(row.user_id)}));
  const mapping=mapLegacySubmissionQuotas(sourceRows,{now,messageLimitRows});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'SUBMISSION_QUOTA_SOURCE_EXPORTED',source_tables:Object.freeze([
    'private.content_rate_limits','public.message_limits','public.profiles']),
    source_row_count:sourceRows.length+messageLimitRows.length,source_digest:digest([second.sourceRows,second.messageLimitRows]),
    snapshot_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
