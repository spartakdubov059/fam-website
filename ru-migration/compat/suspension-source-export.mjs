import {createHash} from 'node:crypto';
import {mapLegacySuspensions} from './suspension-migration.mjs';

const FIELDS=Object.freeze(['id','school_id','target_id','issued_by','target_role','duration_hours','reason','status',
  'expires_at','lifted_at','lifted_by','lift_reason','created_at']);
const PROFILE_FIELDS=Object.freeze(['id','school_id']);
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const SQL=`SELECT id,school_id,target_id,issued_by,target_role,duration_hours,reason,status,
  ${TIME('expires_at')} AS expires_at,${TIME('lifted_at')} AS lifted_at,lifted_by,lift_reason,
  ${TIME('created_at')} AS created_at
  FROM public.account_suspensions WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const PROFILE_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest=value=>createHash('sha256').update(JSON.stringify(['fam-ru-account-suspensions-snapshot-v1',value])).digest('hex');
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});

async function readSuspensions(query,{pageSize,maxRows}){
  const suspensions=[];let after=null;
  for(;;){
    let result;
    try{result=await query(SQL,[after,pageSize]);}catch{throw sourceError('SUSPENSION_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('SUSPENSION_SOURCE_PAGE_INVALID');
    if(suspensions.length+result.rows.length>maxRows)throw sourceError('SUSPENSION_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
          ||(after!==null&&row.id<=after)||(suspensions.length&&row.id<=suspensions.at(-1).id))
        throw sourceError('SUSPENSION_SOURCE_PAGINATION_INVALID');
      suspensions.push(row);
    }
    after=suspensions.at(-1).id;if(result.rows.length<pageSize)break;
  }
  return suspensions;
}

// Reads only restriction state and minimum school links; never reads auth.users,
// email, credentials, or tokens. A caller must supply a truly read-only pool.
export function createPostgresSuspensionSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000,reviewerIds=[]}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>250
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000
        ||!Array.isArray(reviewerIds)||reviewerIds.length>10000||reviewerIds.some(id=>!UUID.test(id))
        ||new Set(reviewerIds).size!==reviewerIds.length)return fail('INVALID_SUSPENSION_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('SUSPENSION_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const suspensions=await readSuspensions(client.query.bind(client),{pageSize,maxRows});
      const ids=[...new Set(suspensions.flatMap(row=>[row.target_id,row.issued_by,row.lifted_by].filter(Boolean)).concat(reviewerIds))].sort();
      let profiles=[];
      if(ids.length){
        const result=await client.query(PROFILE_SQL,[ids]);const expected=new Set(ids);
        if(!Array.isArray(result?.rows)||result.rows.length!==ids.length
            ||result.rows.some((row,index)=>!exact(row,PROFILE_FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
              ||!expected.has(row.id)||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
              ||(index>0&&row.id<=result.rows[index-1].id)))throw sourceError('SUSPENSION_SOURCE_PROFILES_INVALID');
        profiles=result.rows;
      }
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,suspensions:Object.freeze(suspensions),profiles:Object.freeze(profiles),
        snapshotDigest:digest([suspensions,profiles])});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'SUSPENSION_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

const validSnapshot=value=>exact(value,['ok','suspensions','profiles','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.suspensions)&&value.suspensions.length<=10000&&value.suspensions.every(row=>exact(row,FIELDS))
  &&Array.isArray(value.profiles)&&value.profiles.length<=40000&&value.profiles.every(row=>exact(row,PROFILE_FIELDS)
    &&typeof row.id==='string'&&UUID.test(row.id)&&typeof row.school_id==='string'&&Boolean(row.school_id.trim())&&row.school_id.length<=128)
  &&value.profiles.every((row,index)=>index===0||row.id>value.profiles[index-1].id)
  &&typeof value.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(value.snapshotDigest)
  &&digest([value.suspensions,value.profiles])===value.snapshotDigest;

function prepareVerifiedLinks(links,sourceProfiles){
  if(!Array.isArray(links)||links.length>40000)return null;
  const schoolBySource=new Map(sourceProfiles.map(row=>[row.id,row.school_id]));const seen=new Set();
  for(const row of links){
    if(!exact(row,['source_user_id','user_id','issuer','subject','school_id'])||!UUID.test(row.source_user_id)
        ||row.user_id!==row.source_user_id||typeof row.issuer!=='string'||!row.issuer.trim()||row.issuer.length>512
        ||typeof row.subject!=='string'||!row.subject.trim()||row.subject.length>512
        ||typeof row.school_id!=='string'||schoolBySource.get(row.source_user_id)!==row.school_id||seen.has(row.source_user_id))return null;
    seen.add(row.source_user_id);
  }
  return seen;
}

// Identity proof must come from the separate two-sided link flow, and audit
// decisions are row-level data review only. Neither is supplied by this module.
export async function exportLegacySuspensions({snapshotReader,linkedProfiles,auditReviewManifest,snapshotAt,
  pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(auditReviewManifest)
      ||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>250
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SUSPENSION_EXPORT_CONFIG');
  if(auditReviewManifest.length>maxRows||auditReviewManifest.some(row=>!UUID.test(row?.reviewed_by)))
    return fail('INVALID_SUSPENSION_AUDIT_REVIEW_MANIFEST');
  const reviewerIds=[...new Set(auditReviewManifest.map(row=>row.reviewed_by))].sort();
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows,reviewerIds});if(!first?.ok)return fail(first?.code??'SUSPENSION_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows,reviewerIds});if(!second?.ok)return fail(second?.code??'SUSPENSION_SOURCE_READ_FAILED');
  }catch{return fail('SUSPENSION_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_SUSPENSION_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('SUSPENSION_SOURCE_CHANGED_DURING_EXPORT');
  const verified=prepareVerifiedLinks(linkedProfiles,second.profiles);
  if(!verified)return fail('SUSPENSION_LINKED_PROFILES_INVALID');
  const sourceIds=new Set(second.suspensions.flatMap(row=>[row.target_id,row.issued_by,row.lifted_by].filter(Boolean)).concat(reviewerIds));
  if([...sourceIds].some(id=>!verified.has(id)))return fail('SUSPENSION_UNLINKED_ACCOUNT');
  const profiles=second.profiles.map(row=>({user_id:row.id,school_id:row.school_id}));
  const mapping=mapLegacySuspensions(second.suspensions,{profiles,snapshotAt,auditReviewManifest});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  return Object.freeze({ok:true,code:'SUSPENSION_SOURCE_EXPORTED',source_table:'public.account_suspensions',
    row_count:second.suspensions.length,source_digest:digest(second.suspensions),snapshot_digest:second.snapshotDigest,
    mapping,live_import_authorized:false});
}
