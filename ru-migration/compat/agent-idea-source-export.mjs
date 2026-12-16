import { createHash } from 'node:crypto';
import { mapLegacyAgentIdeas } from './agent-idea-migration.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields=['id','title','summary','benefit','complexity','risk','evidence_kind','evidence_summary','status',
  'proposed_by','reviewed_by','reviewed_at','decision_note','created_at','updated_at','school_id','report_date','agent_rule_key'];
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(rows,profiles,schools)=>createHash('sha256').update(JSON.stringify(['fam-ru-agent-ideas-v1',rows,profiles,schools])).digest('hex');
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const SQL=`SELECT id,title,summary,benefit,complexity,risk,evidence_kind,evidence_summary,status,proposed_by,
  reviewed_by,${TIME('reviewed_at')} AS reviewed_at,decision_note,${TIME('created_at')} AS created_at,
  ${TIME('updated_at')} AS updated_at,school_id,report_date::text AS report_date,agent_rule_key
  FROM private.fam_agent_ideas WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;

// Contains private text. Keep this reader in the authorized process and never
// send its snapshots to external models or logs. Review is required per row.
export function createPostgresAgentIdeaReader(pool) {
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}) {
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)
      return fail('INVALID_AGENT_IDEA_SOURCE_CONFIG');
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
      const userIds=[...new Set(rows.map(r=>r.reviewed_by).filter(Boolean))].sort();
      const schoolIds=[...new Set(rows.map(r=>r.school_id).filter(Boolean))].sort();
      if(userIds.some(id=>typeof id!=='string'||!UUID.test(id))||schoolIds.some(id=>typeof id!=='string'||id.length>128))throw Error();
      const profiles=userIds.length?(await client.query('SELECT id,school_id FROM public.profiles WHERE id=ANY($1::uuid[]) ORDER BY id ASC',[userIds])).rows:[];
      const schools=schoolIds.length?(await client.query('SELECT id FROM public.schools WHERE id=ANY($1::text[]) ORDER BY id ASC',[schoolIds])).rows:[];
      if(!Array.isArray(profiles)||profiles.some((p,i)=>!exact(p,['id','school_id'])||p.id!==userIds[i]||typeof p.school_id!=='string')
        ||!Array.isArray(schools)||schools.some((s,i)=>!exact(s,['id'])||s.id!==schoolIds[i]))throw Error();
      await client.query('COMMIT');begun=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),profiles:Object.freeze(profiles),schools:Object.freeze(schools),
        snapshotDigest:digest(rows,profiles,schools)});
    }catch{
      if(begun)try{await client.query('ROLLBACK');}catch{}
      return fail('AGENT_IDEA_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{}}
  }});
}

export async function exportLegacyAgentIdeas({snapshotReader,linkedProfiles,reviewManifest,pageSize=100,maxRows=10000}={}) {
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(linkedProfiles)||!Array.isArray(reviewManifest)
    ||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)
    return fail('INVALID_AGENT_IDEA_SOURCE_CONFIG');
  let first,second;
  try {
    first=await snapshotReader.readSnapshot({pageSize,maxRows});if(!first?.ok)return fail(first?.code??'AGENT_IDEA_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});if(!second?.ok)return fail(second?.code??'AGENT_IDEA_SOURCE_READ_FAILED');
  }catch{return fail('AGENT_IDEA_SOURCE_READ_FAILED');}
  const valid=s=>exact(s,['ok','rows','profiles','schools','snapshotDigest'])&&s.ok===true&&Array.isArray(s.rows)
    &&s.rows.length<=maxRows&&s.rows.every(r=>exact(r,fields))&&Array.isArray(s.profiles)&&s.profiles.length<=maxRows
    &&Array.isArray(s.schools)&&s.schools.length<=maxRows&&s.snapshotDigest===digest(s.rows,s.profiles,s.schools);
  if(!valid(first)||!valid(second))return fail('INVALID_AGENT_IDEA_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('AGENT_IDEA_SOURCE_CHANGED');
  const sourceProfiles=new Map(second.profiles.map(p=>[p.id,p.school_id])),seen=new Set(),profiles=[];
  for(const p of linkedProfiles) {
    if(!exact(p,['user_id','school_id'])||typeof p.user_id!=='string'||!UUID.test(p.user_id)||seen.has(p.user_id)
      ||sourceProfiles.get(p.user_id)!==p.school_id||!p.school_id)return fail('AGENT_IDEA_LINKED_PROFILES_INVALID');
    seen.add(p.user_id);profiles.push(p);
  }
  const mapping=mapLegacyAgentIdeas(second.rows,{profiles,schools:second.schools.map(s=>({school_id:s.id})),reviewManifest});
  if(!mapping.ok)return mapping;
  return Object.freeze({ok:true,code:'AGENT_IDEA_SOURCE_EXPORTED',source_table:'private.fam_agent_ideas',
    row_count:second.rows.length,snapshot_digest:second.snapshotDigest,mapping,live_import_authorized:false});
}
