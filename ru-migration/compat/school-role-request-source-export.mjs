import { createHash } from 'node:crypto';
import { mapLegacySchoolRoleRequests } from './school-role-request-migration.mjs';

const REQUEST_FIELDS=Object.freeze(['id','user_id','school_id','applicant_note','status','created_at',
  'review_started_by','review_started_at','reviewed_by','reviewed_at']);
const PROFILE_FIELDS=Object.freeze(['id','school_id']);
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const REQUEST_SQL=`SELECT id,user_id,school_id,applicant_note,status,
  ${TIME('created_at')} AS created_at,review_started_by,${TIME('review_started_at')} AS review_started_at,
  reviewed_by,${TIME('reviewed_at')} AS reviewed_at
  FROM public.school_admin_requests WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const PROFILE_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const digest=value=>createHash('sha256').update(JSON.stringify(['fam-ru-school-role-requests-v1',value])).digest('hex');
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function readRequests(query,{pageSize,maxRows}){
  const rows=[];let after=null;
  for(;;){
    let result;
    try{result=await query(REQUEST_SQL,[after,pageSize]);}catch{throw sourceError('SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('SCHOOL_ROLE_REQUEST_SOURCE_PAGE_INVALID');
    if(rows.length+result.rows.length>maxRows)throw sourceError('SCHOOL_ROLE_REQUEST_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,REQUEST_FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
          ||(after!==null&&row.id<=after)||(rows.length&&row.id<=rows.at(-1).id))
        throw sourceError('SCHOOL_ROLE_REQUEST_SOURCE_PAGINATION_INVALID');
      rows.push(row);
    }
    after=rows.at(-1).id;if(result.rows.length<pageSize)break;
  }
  return rows;
}

// Reads only role-request state and the school links needed to validate it.
// Free-form review_note, profiles' personal fields, auth.users, and credentials
// are excluded. The query requires a read-only repeatable-read connection.
export function createPostgresSchoolRoleRequestSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SCHOOL_ROLE_REQUEST_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const requests=await readRequests(client.query.bind(client),{pageSize,maxRows});
      const profileIds=[...new Set(requests.flatMap(row=>[row.user_id,row.review_started_by,row.reviewed_by]).filter(Boolean))].sort();
      let profiles=[];
      if(profileIds.length){
        const result=await client.query(PROFILE_SQL,[profileIds]);
        const requested=new Set(profileIds);
        if(!Array.isArray(result?.rows)||result.rows.length!==profileIds.length
            ||result.rows.some((row,index)=>!exact(row,PROFILE_FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
              ||!requested.has(row.id)||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
              ||(index>0&&row.id<=result.rows[index-1].id)))throw sourceError('SCHOOL_ROLE_REQUEST_SOURCE_PROFILES_INVALID');
        profiles=result.rows;
      }
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,requests:Object.freeze(requests),profiles:Object.freeze(profiles),
        snapshotDigest:digest([requests,profiles])});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

const validSnapshot=value=>exact(value,['ok','requests','profiles','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.requests)&&value.requests.length<=10000&&value.requests.every(row=>exact(row,REQUEST_FIELDS))
  &&Array.isArray(value.profiles)&&value.profiles.length<=30000&&value.profiles.every(row=>exact(row,PROFILE_FIELDS)
    &&typeof row.id==='string'&&UUID.test(row.id)&&typeof row.school_id==='string'&&Boolean(row.school_id.trim())&&row.school_id.length<=128)
  &&value.profiles.every((row,index)=>index===0||row.id>value.profiles[index-1].id)
  &&typeof value.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(value.snapshotDigest)
  &&digest([value.requests,value.profiles])===value.snapshotDigest;

function prepareLinkedProfiles(linkedProfiles,sourceProfiles){
  if(!Array.isArray(linkedProfiles)||linkedProfiles.length>30000)return null;
  const sourceById=new Map(sourceProfiles.map(row=>[row.id,row.school_id]));
  const seen=new Set(),mapped=[];
  for(const row of linkedProfiles){
    if(!exact(row,['user_id','issuer','subject','school_id'])||!UUID.test(row.user_id)
        ||seen.has(row.user_id)||sourceById.get(row.user_id)!==row.school_id)return null;
    seen.add(row.user_id);mapped.push(row);
  }
  return mapped;
}

export async function exportLegacySchoolRoleRequests({snapshotReader,linkedProfiles,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SCHOOL_ROLE_REQUEST_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');
  }catch{return fail('SCHOOL_ROLE_REQUEST_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_SCHOOL_ROLE_REQUEST_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest||first.requests.length!==second.requests.length
      ||first.profiles.length!==second.profiles.length)return fail('SCHOOL_ROLE_REQUEST_SOURCE_CHANGED_DURING_EXPORT');
  const identityRows=prepareLinkedProfiles(linkedProfiles,second.profiles);
  if(!identityRows)return fail('SCHOOL_ROLE_REQUEST_LINKED_PROFILES_INVALID');
  const rows=second.requests.map(row=>({...row,review_note:null}));
  const mapping=mapLegacySchoolRoleRequests(rows,{profiles:identityRows});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'SCHOOL_ROLE_REQUEST_SOURCE_EXPORTED',source_tables:Object.freeze([
    'public.school_admin_requests','public.profiles']),row_count:mapping.source_request_count,
    source_digest:digest(second.requests),snapshot_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
