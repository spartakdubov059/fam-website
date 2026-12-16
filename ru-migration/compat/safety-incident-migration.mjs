import {sanitizeSafetyEvidenceExcerpt} from '../app/backend/policies/safety-signal.mjs';
import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[0-9a-f]{64}$/;
const SOURCES=new Set(['message','idea','listing','image']);
const CATEGORIES=new Set(['targeted_harassment','hate_or_discrimination','threat_or_intimidation','negative_personal_call','spam_or_repeated_abuse','unsafe_image','personal_data_in_image','unclear_safety_signal']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const fields=['id','school_id','pair_fingerprint','source_kind','category','severity','created_at','reviewed_at','reviewed_by','actor_id','target_id','source_origin','evidence_excerpt'];
const time=value=>{if(typeof value!=='string')return false;try{toYdbTimestamp(value);return Number.isFinite(Date.parse(value));}catch{return false;}};

// Minimize sensitive source incidents before they enter the RU-only review table.
// This module has no source database client and never sends content to a model.
export function mapLegacySafetyIncidents(sourceRows,{profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles))return fail('INVALID_SAFETY_INCIDENT_INPUT');
  const profileSchool=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)||typeof profile.school_id!=='string'
      ||!profile.school_id.trim()||profile.school_id.length>128||profileSchool.has(profile.user_id))return fail('INVALID_SAFETY_INCIDENT_PROFILES');
    profileSchool.set(profile.user_id,profile.school_id);
  }
  const ids=new Set(),keys=new Set(),rows=[];
  for(let index=0;index<sourceRows.length;index++){
    const row=sourceRows[index];
    if(!exact(row,fields)||!UUID.test(row.id)||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
      ||!HASH.test(row.pair_fingerprint)||!SOURCES.has(row.source_kind)||!CATEGORIES.has(row.category)
      ||!['medium','high'].includes(row.severity)||!time(row.created_at)
      ||(row.reviewed_at!==null&&!time(row.reviewed_at))
      ||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))||(row.actor_id!==null&&!UUID.test(row.actor_id))
      ||(row.target_id!==null&&!UUID.test(row.target_id))
      ||(row.source_origin!==null&&(typeof row.source_origin!=='string'||row.source_origin.length>120||!/^[a-z0-9.-]+$/.test(row.source_origin)))
      ||(row.evidence_excerpt!==null&&(typeof row.evidence_excerpt!=='string'||row.evidence_excerpt.length>260
        ||sanitizeSafetyEvidenceExcerpt(row.evidence_excerpt)!==row.evidence_excerpt))
      ||(row.source_kind==='image'&&row.evidence_excerpt!==null))return {...fail('INVALID_SAFETY_INCIDENT_ROW'),row_index:index};
    if(ids.has(row.id))return {...fail('DUPLICATE_SAFETY_INCIDENT_ID'),row_index:index};
    ids.add(row.id);
    for(const userId of [row.actor_id,row.target_id,row.reviewed_by]){
      if(userId!==null&&profileSchool.get(userId)!==row.school_id)return {...fail('SAFETY_INCIDENT_PROFILE_LINK_REQUIRED'),row_index:index};
    }
    const mapped=Object.freeze({school_id:row.school_id,pair_fingerprint:row.pair_fingerprint,source_kind:row.source_kind,
      category:row.category,incident_id:row.id,severity:row.severity,created_at:row.created_at,reviewed_at:row.reviewed_at,
      reviewed_by:row.reviewed_by,actor_id:row.actor_id,target_id:row.target_id,source_origin:row.source_origin,evidence_excerpt:row.evidence_excerpt});
    const key=JSON.stringify([mapped.school_id,mapped.pair_fingerprint,mapped.source_kind,mapped.category,mapped.incident_id]);
    if(keys.has(key))return {...fail('DUPLICATE_SAFETY_INCIDENT_TARGET_KEY'),row_index:index};
    keys.add(key);rows.push(mapped);
  }
  rows.sort((a,b)=>a.school_id.localeCompare(b.school_id)||a.incident_id.localeCompare(b.incident_id));
  return Object.freeze({ok:true,code:'SAFETY_INCIDENT_MAPPING_READY',rows:Object.freeze(rows),live_import_authorized:false});
}
