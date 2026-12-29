import {reconcileDeletionCutover} from './deletion-cutover-reconciliation.mjs';
import {createHash} from 'node:crypto';
import {mapLegacyAccountDeletionRequests} from './account-deletion-request-migration.mjs';

const FIELDS=Object.freeze(['id','school_id','requester_id','target_id','target_role','reason_code','reason','status',
  'reviewer_id','reviewed_at','review_note','created_at']);
const PROFILE_FIELDS=Object.freeze(['id','school_id']);
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const REQUEST_SQL=`SELECT id,school_id,requester_id,target_id,target_role,reason_code,reason,status,reviewer_id,
  ${TIME('reviewed_at')} AS reviewed_at,review_note,${TIME('created_at')} AS created_at
  FROM public.account_deletion_requests WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const PROFILE_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const snapshotHash=(requests,profiles)=>hash(['fam-ru-account-deletion-request-snapshot-v1',requests,profiles]);
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});

export const legacyAccountDeletionRequestReviewDigest=row=>{
  if(!exact(row,FIELDS))throw new TypeError('invalid legacy account deletion request row');
  return hash(FIELDS.map(field=>[field,row[field]]));
};

async function readRequests(query,{pageSize,maxRows}){
  const requests=[];let after=null;
  for(;;){
    let result;
    try{result=await query(REQUEST_SQL,[after,pageSize]);}catch{throw sourceError('DELETION_REQUEST_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('DELETION_REQUEST_SOURCE_PAGE_INVALID');
    if(requests.length+result.rows.length>maxRows)throw sourceError('DELETION_REQUEST_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
          ||(after!==null&&row.id<=after)||(requests.length&&row.id<=requests.at(-1).id))
        throw sourceError('DELETION_REQUEST_SOURCE_PAGINATION_INVALID');
      requests.push(row);
    }
    after=requests.at(-1).id;if(result.rows.length<pageSize)break;
  }
  return requests;
}

// Read-only bounded source snapshot. Masked emails and auth.users are not read;
// only request fields and minimum profile-school links are selected.
export function createPostgresAccountDeletionRequestSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_DELETION_REQUEST_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('DELETION_REQUEST_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const requests=await readRequests(client.query.bind(client),{pageSize,maxRows});
      const ids=[...new Set(requests.flatMap(row=>[row.requester_id,row.target_id,row.reviewer_id].filter(Boolean)))].sort();
      let profiles=[];
      if(ids.length){
        const result=await client.query(PROFILE_SQL,[ids]);const expected=new Set(ids);
        if(!Array.isArray(result?.rows)||result.rows.length!==ids.length
            ||result.rows.some((row,index)=>!exact(row,PROFILE_FIELDS)||typeof row.id!=='string'||!UUID.test(row.id)
              ||!expected.has(row.id)||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
              ||(index>0&&row.id<=result.rows[index-1].id)))throw sourceError('DELETION_REQUEST_SOURCE_PROFILES_INVALID');
        profiles=result.rows;
      }
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,requests:Object.freeze(requests),profiles:Object.freeze(profiles),
        snapshotDigest:snapshotHash(requests,profiles)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'DELETION_REQUEST_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

const validSnapshot=value=>exact(value,['ok','requests','profiles','snapshotDigest'])&&value.ok===true
  &&Array.isArray(value.requests)&&value.requests.length<=10000&&value.requests.every(row=>exact(row,FIELDS))
  &&Array.isArray(value.profiles)&&value.profiles.length<=30000&&value.profiles.every(row=>exact(row,PROFILE_FIELDS)
    &&typeof row.id==='string'&&UUID.test(row.id)&&typeof row.school_id==='string'&&Boolean(row.school_id.trim())&&row.school_id.length<=128)
  &&value.profiles.every((row,index)=>index===0||row.id>value.profiles[index-1].id)
  &&typeof value.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(value.snapshotDigest)
  &&snapshotHash(value.requests,value.profiles)===value.snapshotDigest;

function prepareIdentityLinks(links,sourceProfiles){
  if(!Array.isArray(links)||links.length>30000)return null;
  const schoolBySource=new Map(sourceProfiles.map(row=>[row.id,row.school_id]));
  const seenSource=new Set(),seenTarget=new Set(),targetBySource=new Map();
  for(const row of links){
    if(!exact(row,['source_user_id','user_id','issuer','subject','school_id'])||!UUID.test(row.source_user_id)
        ||!UUID.test(row.user_id)||typeof row.issuer!=='string'||!row.issuer.trim()||row.issuer.length>512
        ||typeof row.subject!=='string'||!row.subject.trim()||row.subject.length>512
        ||typeof row.school_id!=='string'||schoolBySource.get(row.source_user_id)!==row.school_id
        ||seenSource.has(row.source_user_id)||seenTarget.has(row.user_id))return null;
    seenSource.add(row.source_user_id);seenTarget.add(row.user_id);targetBySource.set(row.source_user_id,row);
  }
  return targetBySource;
}

// The crosswalk must come from the separately verified account-link process;
// this function checks its shape and school links but does not prove ownership.
// Likewise, row-level approval below is a content/data-quality gate only, not
// legal approval, operator authority, or permission to import live records.
export async function exportLegacyAccountDeletionRequests({snapshotReader,linkedProfiles,reviewManifest,deletionInventoryReader,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||(reviewManifest!==undefined&&!Array.isArray(reviewManifest))
      ||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_DELETION_REQUEST_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});if(!first?.ok)return fail(first?.code??'DELETION_REQUEST_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});if(!second?.ok)return fail(second?.code??'DELETION_REQUEST_SOURCE_READ_FAILED');
  }catch{return fail('DELETION_REQUEST_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_DELETION_REQUEST_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('DELETION_REQUEST_SOURCE_CHANGED_DURING_EXPORT');
  const rawManifest=reviewManifest??[],decisions=new Map();
  for(const row of rawManifest){
    if(!exact(row,['source_id','source_sha256','decision'])||typeof row.source_id!=='string'
        ||typeof row.source_sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.source_sha256)
        ||row.decision!=='approved'||decisions.has(row.source_id))return fail('INVALID_DELETION_REQUEST_REVIEW_MANIFEST');
    decisions.set(row.source_id,row.source_sha256);
  }
  if(decisions.size!==second.requests.length)return fail('DELETION_REQUEST_REVIEW_REQUIRED');
  for(const row of second.requests){
    if(decisions.get(row.id)!==legacyAccountDeletionRequestReviewDigest(row))return fail('DELETION_REQUEST_REVIEW_CONTENT_MISMATCH');
  }
  const links=prepareIdentityLinks(linkedProfiles,second.profiles);
  if(!links)return fail('DELETION_REQUEST_LINKED_PROFILES_INVALID');
  const sourceIds=new Set(second.requests.flatMap(row=>[row.requester_id,row.target_id,row.reviewer_id].filter(Boolean)));
  if([...sourceIds].some(id=>!links.has(id)))return fail('DELETION_REQUEST_UNLINKED_ACCOUNT');
  const profiles=second.profiles.map(row=>({user_id:links.get(row.id)?.user_id??row.id,school_id:row.school_id}));
  const requests=second.requests.map(row=>({...row,requester_id:links.get(row.requester_id)?.user_id??row.requester_id,
    target_id:links.get(row.target_id)?.user_id??row.target_id,
    reviewer_id:row.reviewer_id===null?null:(links.get(row.reviewer_id)?.user_id??row.reviewer_id)}));
  const mapping=mapLegacyAccountDeletionRequests(requests,{profiles});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  // An absent job inventory is unknown, never an empty set. This reader must
  // be supplied by a separately reviewed source adapter.
  if(requests.length){
    if(typeof deletionInventoryReader?.readSnapshot!=='function')return fail('DELETION_JOB_INVENTORY_REQUIRED');
    let a,b;
    try{
      a=await deletionInventoryReader.readSnapshot(second.snapshotDigest);
      b=await deletionInventoryReader.readSnapshot(second.snapshotDigest);
      if(!a||!b||a.request_snapshot_digest!==second.snapshotDigest||b.request_snapshot_digest!==second.snapshotDigest
        ||hash(a)!==hash(b))return fail('DELETION_JOB_INVENTORY_CHANGED');
    }catch{return fail('DELETION_JOB_INVENTORY_UNAVAILABLE');}
    const reconciliation=reconcileDeletionCutover(b);
    if(!reconciliation.ok)return fail(reconciliation.code);
    const allowed=new Set([...links.values()].map(link=>link.user_id));
    if(reconciliation.plan.some(job=>!allowed.has(job.user_id)))return fail('DELETION_JOB_ACCOUNT_UNLINKED');
    // Request export does not create durable deletion jobs. Never silently
    // discard a reviewed resume instruction or issue a lease in this exporter.
    if(reconciliation.plan.some(job=>job.action==='resume_with_new_lease'))
      return fail('DELETION_JOB_RESUME_REQUIRED');

  }

  return Object.freeze({ok:true,code:'DELETION_REQUEST_SOURCE_EXPORTED',source_table:'public.account_deletion_requests',
    row_count:requests.length,source_digest:hash(second.requests),snapshot_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
