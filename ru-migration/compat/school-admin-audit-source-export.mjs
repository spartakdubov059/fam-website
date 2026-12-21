import { createHash } from 'node:crypto';
import { mapLegacySchoolAdminAudit } from './school-admin-audit-migration.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields=['id','school_id','actor_id','target_id','action','details','created_at'];
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(rows,profiles)=>createHash('sha256').update(JSON.stringify(['fam-ru-school-admin-audit-v1',rows,profiles])).digest('hex');
// Unknown JSON fields or oversized free text produce NULL, which the mapper
// rejects. Never silently discard an unrecognized audit detail.
const SQL=`SELECT id,school_id,actor_id,target_id,action,
  CASE WHEN jsonb_typeof(details)='object' AND action='role_revoked'
    AND details ? 'previous_role' AND (details - ARRAY['previous_role'])='{}'::jsonb
    AND details->>'previous_role' IN ('council_member','school_admin')
    THEN jsonb_build_object('previous_role',details->'previous_role')
  WHEN jsonb_typeof(details)='object' AND action IN ('role_granted','application_rejected')
    AND details ?& ARRAY['assigned_role','requested_role','request_id']
    AND (details - ARRAY['assigned_role','requested_role','request_id'])='{}'::jsonb
    AND jsonb_typeof(details->'requested_role')='string'
    AND char_length(details->>'requested_role') BETWEEN 5 AND 160
    AND jsonb_typeof(details->'request_id')='string'
    AND details->>'request_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND ((action='role_granted' AND details->>'assigned_role' IN ('council_member','school_admin'))
      OR (action='application_rejected' AND details->'assigned_role'='null'::jsonb))
    THEN jsonb_build_object('assigned_role',details->'assigned_role','request_id',details->'request_id',
      'requested_role','validated-role-label') ELSE NULL END AS details,
  CASE WHEN created_at IS NULL THEN NULL ELSE to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS created_at
  FROM public.council_admin_audit WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const PROFILE_SQL='SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC';

export function createPostgresSchoolAdminAuditReader(pool) {
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}) {
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)
      return fail('INVALID_SCHOOL_ADMIN_AUDIT_EXPORT_CONFIG');
    let client,begun=false;
    try {
      client=await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); begun=true;
      const rows=[]; let after=null;
      for(;;) {
        const page=await client.query(SQL,[after,pageSize]);
        if(!Array.isArray(page?.rows)||page.rows.length>pageSize||rows.length+page.rows.length>maxRows)throw Error('invalid page');
        for(const row of page.rows) {
          if(!exact(row,fields)||typeof row.id!=='string'||!UUID.test(row.id)||(after!==null&&row.id<=after)
              ||(rows.length&&row.id<=rows.at(-1).id))throw Error('invalid row');
          rows.push(row);
        }
        if(page.rows.length<pageSize)break;
        after=rows.at(-1).id;
      }
      const ids=[...new Set(rows.flatMap(row=>[row.actor_id,row.target_id]).filter(Boolean))].sort();
      if(ids.some(id=>typeof id!=='string'||!UUID.test(id)))throw Error('invalid profile id');
      const profiles=ids.length?(await client.query(PROFILE_SQL,[ids])).rows:[];
      if(!Array.isArray(profiles)||profiles.length!==ids.length||profiles.some((row,i)=>
        !exact(row,['id','school_id'])||row.id!==ids[i]||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128))
        throw Error('invalid profile');
      await client.query('COMMIT'); begun=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),profiles:Object.freeze(profiles),snapshotDigest:digest(rows,profiles)});
    } catch {
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('SCHOOL_ADMIN_AUDIT_SOURCE_READ_FAILED');
    } finally { try{client?.release?.();}catch{} }
  }});
}

// Source identities must already have been independently linked. An audit row
// never creates an identity or grants a role.
export async function exportLegacySchoolAdminAudit({snapshotReader,linkedProfiles,pageSize=100,maxRows=10000}={}) {
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(linkedProfiles)
    ||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)
    return fail('INVALID_SCHOOL_ADMIN_AUDIT_EXPORT_CONFIG');
  let first,second;
  try {
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'SCHOOL_ADMIN_AUDIT_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'SCHOOL_ADMIN_AUDIT_SOURCE_READ_FAILED');
  }catch{return fail('SCHOOL_ADMIN_AUDIT_SOURCE_READ_FAILED');}
  const valid=s=>exact(s,['ok','rows','profiles','snapshotDigest'])&&s.ok===true&&Array.isArray(s.rows)
    &&s.rows.length<=maxRows&&Array.isArray(s.profiles)&&s.profiles.length<=maxRows*2
    &&s.snapshotDigest===digest(s.rows,s.profiles);
  if(!valid(first)||!valid(second))return fail('INVALID_SCHOOL_ADMIN_AUDIT_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('SCHOOL_ADMIN_AUDIT_SOURCE_CHANGED');
  const source=new Map(second.profiles.map(row=>[row.id,row.school_id])), linked=new Map();
  for(const row of linkedProfiles) {
    if(!exact(row,['user_id','school_id'])||typeof row.user_id!=='string'||!UUID.test(row.user_id)
      ||linked.has(row.user_id)||source.get(row.user_id)!==row.school_id||!row.school_id)
      return fail('SCHOOL_ADMIN_AUDIT_LINKED_PROFILES_INVALID');
    linked.set(row.user_id,row.school_id);
  }
  const mapping=mapLegacySchoolAdminAudit(second.rows,{profiles:[...linked].map(([user_id,school_id])=>({user_id,school_id}))});
  if(!mapping.ok)return mapping;
  return Object.freeze({ok:true,code:'SCHOOL_ADMIN_AUDIT_SOURCE_EXPORTED',source_table:'public.council_admin_audit',
    row_count:second.rows.length,snapshot_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
