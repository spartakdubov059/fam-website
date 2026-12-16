import { createHash } from 'node:crypto';
import { mapLegacySafetyIncidents } from './safety-incident-migration.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA=/^[a-f0-9]{64}$/;
const fields=['id','school_id','pair_fingerprint','source_kind','category','severity','created_at','reviewed_at',
  'reviewed_by','actor_id','target_id','source_origin','evidence_excerpt'];
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const safetyIncidentReviewDigest=row=>hash(['fam-ru-safety-review-v1',fields.map(key=>row[key])]);
const snapshotDigest=(rows,profiles)=>hash(['fam-ru-safety-source-v1',rows,profiles]);
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const SQL=`SELECT id,school_id,pair_fingerprint,source_kind,category,severity,
  ${TIME('created_at')} AS created_at,${TIME('reviewed_at')} AS reviewed_at,
  reviewed_by,actor_id,target_id,source_origin,evidence_excerpt
  FROM public.fam_safety_incidents WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const PROFILE_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';

// Restricted read-only pool only. The snapshot contains sensitive evidence and
// must remain inside the authorized process. Nothing is sent to external models.
export function createPostgresSafetyIncidentReader(pool) {
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}) {
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)
      return fail('INVALID_SAFETY_SOURCE_CONFIG');
    let client,begun=false;
    try {
      client=await pool.connect();await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
      const rows=[];let after=null;
      for(;;) {
        const page=await client.query(SQL,[after,pageSize]);
        if(!Array.isArray(page?.rows)||page.rows.length>pageSize||rows.length+page.rows.length>maxRows)throw Error();
        for(const row of page.rows) {
          if(!exact(row,fields)||typeof row.id!=='string'||!UUID.test(row.id)||(after!==null&&row.id<=after)
            ||(rows.length&&row.id<=rows.at(-1).id))throw Error();
          rows.push(row);
        }
        if(page.rows.length<pageSize)break;
        after=rows.at(-1).id;
      }
      const ids=[...new Set(rows.flatMap(row=>[row.actor_id,row.target_id,row.reviewed_by]).filter(Boolean))].sort();
      if(ids.some(id=>typeof id!=='string'||!UUID.test(id)))throw Error();
      const profiles=ids.length?(await client.query(PROFILE_SQL,[ids])).rows:[];
      if(!Array.isArray(profiles)||profiles.length!==ids.length||profiles.some((row,i)=>
        !exact(row,['id','school_id'])||row.id!==ids[i]||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128))throw Error();
      await client.query('COMMIT');begun=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),profiles:Object.freeze(profiles),snapshotDigest:snapshotDigest(rows,profiles)});
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('SAFETY_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{}}
  }});
}

// Review decisions bind to exact source fields. Excluded rows are counted,
// never returned. Retention and target TTL are checked before producing a plan.
export async function exportLegacySafetyIncidents({snapshotReader,linkedProfiles,decisions,nowMs=Date.now(),pageSize=100,maxRows=10000}={}) {
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(linkedProfiles)||!Array.isArray(decisions)
    ||decisions.length>10000||!Number.isSafeInteger(nowMs)||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
    ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_SAFETY_SOURCE_CONFIG');
  let first,second;
  try {
    first=await snapshotReader.readSnapshot({pageSize,maxRows});if(!first?.ok)return fail(first?.code??'SAFETY_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});if(!second?.ok)return fail(second?.code??'SAFETY_SOURCE_READ_FAILED');
  }catch{return fail('SAFETY_SOURCE_READ_FAILED');}
  const valid=s=>exact(s,['ok','rows','profiles','snapshotDigest'])&&s.ok===true&&Array.isArray(s.rows)
    &&s.rows.length<=maxRows&&s.rows.every(row=>exact(row,fields))&&Array.isArray(s.profiles)
    &&s.profiles.length<=maxRows*3&&s.snapshotDigest===snapshotDigest(s.rows,s.profiles);
  if(!valid(first)||!valid(second))return fail('INVALID_SAFETY_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('SAFETY_SOURCE_CHANGED');
  const sourceProfiles=new Map(second.profiles.map(row=>[row.id,row.school_id])),linked=new Map();
  for(const row of linkedProfiles) {
    if(!exact(row,['user_id','school_id'])||typeof row.user_id!=='string'||!UUID.test(row.user_id)
      ||linked.has(row.user_id)||sourceProfiles.get(row.user_id)!==row.school_id||!row.school_id)
      return fail('SAFETY_SOURCE_LINKED_PROFILES_INVALID');
    linked.set(row.user_id,row.school_id);
  }
  const review=new Map();
  for(const item of decisions) {
    if(!exact(item,['id','sha256','decision'])||typeof item.id!=='string'||!UUID.test(item.id)
      ||typeof item.sha256!=='string'||!SHA.test(item.sha256)||!['retain_minimized','exclude'].includes(item.decision)||review.has(item.id))
      return fail('INVALID_SAFETY_REVIEW');
    review.set(item.id,item);
  }
  if(review.size!==second.rows.length)return fail('SAFETY_REVIEW_REQUIRED');
  const retained=[];let excluded=0;
  for(const row of second.rows) {
    const decision=review.get(row.id);
    if(!decision||decision.sha256!==safetyIncidentReviewDigest(row))return fail('SAFETY_REVIEW_REQUIRED');
    if(decision.decision==='exclude'){excluded++;continue;}
    const age=nowMs-Date.parse(row.created_at);
    if(!Number.isFinite(age)||age<0||age>=90*86400000)return fail('SAFETY_RETENTION_REVIEW_REQUIRED');
    for(const id of [row.actor_id,row.target_id,row.reviewed_by])
      if(id!==null&&linked.get(id)!==row.school_id)return fail('SAFETY_INCIDENT_PROFILE_LINK_REQUIRED');
    retained.push(row);
  }
  const mapping=mapLegacySafetyIncidents(retained,{profiles:[...linked].map(([user_id,school_id])=>({user_id,school_id}))});
  if(!mapping.ok)return mapping;
  return Object.freeze({ok:true,code:'SAFETY_SOURCE_EXPORTED',source_table:'public.fam_safety_incidents',
    snapshot_digest:second.snapshotDigest,retained:retained.length,excluded,mapping,live_import_authorized:false});
}
