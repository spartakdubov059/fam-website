import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[0-9a-f]{64}$/;
const SOURCES=new Set(['message','idea','listing','image']);
const CATEGORIES=new Set(['targeted_harassment','hate_or_discrimination','threat_or_intimidation','negative_personal_call','spam_or_repeated_abuse','unsafe_image','personal_data_in_image','unclear_safety_signal']);
const FIELDS=['school_id','pair_fingerprint','source_kind','category','incident_id','severity','created_at','reviewed_at','reviewed_by','actor_id','target_id','source_origin','evidence_excerpt'];
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const validTime=value=>{if(typeof value!=='string')return false;try{toYdbTimestamp(value);return Number.isFinite(Date.parse(value));}catch{return false;}};
const errorCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};

function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','live_import_authorized'])||mapped.ok!==true||mapped.code!=='SAFETY_INCIDENT_MAPPING_READY'
    ||mapped.live_import_authorized!==false||!Array.isArray(mapped.rows)||mapped.rows.length>10000)return fail('INVALID_SAFETY_INCIDENT_IMPORT_PLAN');
  const keys=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,FIELDS)||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
      ||!HASH.test(row.pair_fingerprint)||!SOURCES.has(row.source_kind)||!CATEGORIES.has(row.category)
      ||!UUID.test(row.incident_id)||!['medium','high'].includes(row.severity)||!validTime(row.created_at)
      ||(row.reviewed_at!==null&&!validTime(row.reviewed_at))||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))
      ||(row.actor_id!==null&&!UUID.test(row.actor_id))||(row.target_id!==null&&!UUID.test(row.target_id))
      ||(row.source_origin!==null&&(typeof row.source_origin!=='string'||row.source_origin.length>120||!/^[a-z0-9.-]+$/.test(row.source_origin)))
      ||(row.evidence_excerpt!==null&&(typeof row.evidence_excerpt!=='string'||row.evidence_excerpt.length>260
        ||/[\u0000-\u001f\u007f]/.test(row.evidence_excerpt)||/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:https?:\/\/|www\.)\S+|(?:\+?\d[\d\s().-]{7,}\d)/i.test(row.evidence_excerpt)))
      ||(row.source_kind==='image'&&row.evidence_excerpt!==null))return fail('INVALID_SAFETY_INCIDENT_IMPORT_ROW');
    const key=JSON.stringify([row.school_id,row.pair_fingerprint,row.source_kind,row.category,row.incident_id]);
    if(keys.has(key))return fail('DUPLICATE_SAFETY_INCIDENT_IMPORT_ROW');keys.add(key);rows.push(Object.freeze({...row}));
  }
  rows.sort((a,b)=>a.school_id.localeCompare(b.school_id)||a.incident_id.localeCompare(b.incident_id));
  return {ok:true,rows};
}

// Transactional target-only importer. It cannot change roles, review incidents,
// access a source system, or authorize a live import.
export function createSafetyIncidentYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid safety incident query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  // Verify every nullable and non-null field on both first insertion and replay.
  // A key-only check cannot detect a truncated or incorrectly encoded record.
  const matches=async(tx,row,key,created,reviewed)=>{
    const same=rows(await tx`SELECT severity = ${row.severity} AS exact_severity,
      created_at = CAST(${created} AS Timestamp) AS exact_created,
      IF(${row.reviewed_at===null},reviewed_at IS NULL,COALESCE(reviewed_at = CAST(${reviewed??'1970-01-01T00:00:00.000000Z'} AS Timestamp?),false)) AS exact_reviewed,
      IF(${row.reviewed_by===null},reviewed_by IS NULL,COALESCE(reviewed_by = CAST(${row.reviewed_by??''} AS Utf8?),false)) AS exact_reviewer,
      IF(${row.actor_id===null},actor_id IS NULL,COALESCE(actor_id = CAST(${row.actor_id??''} AS Utf8?),false)) AS exact_actor,
      IF(${row.target_id===null},target_id IS NULL,COALESCE(target_id = CAST(${row.target_id??''} AS Utf8?),false)) AS exact_target,
      IF(${row.source_origin===null},source_origin IS NULL,COALESCE(source_origin = CAST(${row.source_origin??''} AS Utf8?),false)) AS exact_origin,
      IF(${row.evidence_excerpt===null},evidence_excerpt IS NULL,COALESCE(evidence_excerpt = CAST(${row.evidence_excerpt??''} AS Utf8?),false)) AS exact_excerpt
      FROM fam_safety_incidents WHERE school_id = ${key[0]} AND pair_fingerprint = ${key[1]} AND source_kind = ${key[2]}
        AND category = ${key[3]} AND incident_id = ${key[4]} LIMIT 2;`);
    return same.length===1&&Object.values(same[0]).every(value=>value===true);
  };
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.rows.length)return {ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted:0,unchanged:0,live_import_authorized:false};
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      for(const row of plan.rows){
        for(const userId of [row.actor_id,row.target_id,row.reviewed_by])if(userId!==null){
          const profile=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${userId} LIMIT 2;`);
          if(profile.length!==1||profile[0].school_id!==row.school_id)abort('SAFETY_INCIDENT_TARGET_PROFILE_MISSING_OR_CONFLICT');
        }
        const key=[row.school_id,row.pair_fingerprint,row.source_kind,row.category,row.incident_id];
        const existing=rows(await tx`SELECT incident_id FROM fam_safety_incidents WHERE school_id = ${key[0]}
          AND pair_fingerprint = ${key[1]} AND source_kind = ${key[2]} AND category = ${key[3]} AND incident_id = ${key[4]} LIMIT 2;`);
        if(existing.length>1)abort('SAFETY_INCIDENT_TARGET_DUPLICATE');
        const created=toYdbTimestamp(row.created_at),reviewed=row.reviewed_at===null?null:toYdbTimestamp(row.reviewed_at);
        if(existing.length){
          if(!await matches(tx,row,key,created,reviewed))abort('SAFETY_INCIDENT_TARGET_CONFLICT');
          unchanged++;continue;
        }
        await tx`INSERT INTO fam_safety_incidents (school_id,pair_fingerprint,source_kind,category,incident_id,severity,created_at,
          reviewed_at,reviewed_by,actor_id,target_id,source_origin,evidence_excerpt) VALUES (${row.school_id},${row.pair_fingerprint},
          ${row.source_kind},${row.category},${row.incident_id},${row.severity},Unwrap(CAST(${created} AS Timestamp)),
          IF(${reviewed===null},CAST(NULL AS Timestamp?),CAST(${reviewed??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)),
          IF(${row.reviewed_by===null},CAST(NULL AS Utf8?),CAST(${row.reviewed_by??''} AS Utf8?)),
          IF(${row.actor_id===null},CAST(NULL AS Utf8?),CAST(${row.actor_id??''} AS Utf8?)),
          IF(${row.target_id===null},CAST(NULL AS Utf8?),CAST(${row.target_id??''} AS Utf8?)),
          IF(${row.source_origin===null},CAST(NULL AS Utf8?),CAST(${row.source_origin??''} AS Utf8?)),
          IF(${row.evidence_excerpt===null},CAST(NULL AS Utf8?),CAST(${row.evidence_excerpt??''} AS Utf8?)));`;
        if(!await matches(tx,row,key,created,reviewed))throw Error('safety incident import postcondition failed');
        inserted++;
      }
      return {ok:true,code:'SAFETY_INCIDENT_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
    });}catch(error){return fail(errorCode(error)??'SAFETY_INCIDENT_IMPORT_ROLLED_BACK');}
  }});
}

export { prepare as validateSafetyIncidentImportPlan };
