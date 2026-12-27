import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const validTime=value=>{
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return false;
  try{toYdbTimestamp(value);return true;}catch{return false;}
};

// Minimize council_admin_audit JSONB to the fixed RU audit shape. Never copy
// arbitrary source details, and never turn historical audit into authority.
export function mapLegacySchoolAdminAudit(sourceRows,{profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles))return fail('INVALID_SCHOOL_ADMIN_AUDIT_INPUT');
  const profileSchool=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)||typeof profile.school_id!=='string'
      ||!profile.school_id.trim()||profile.school_id.length>128||profileSchool.has(profile.user_id))return fail('INVALID_SCHOOL_ADMIN_AUDIT_PROFILES');
    profileSchool.set(profile.user_id,profile.school_id);
  }
  const ids=new Set(),mapped=[];
  for(let index=0;index<sourceRows.length;index++){
    const row=sourceRows[index];
    if(!exact(row,['id','school_id','actor_id','target_id','action','details','created_at'])||!UUID.test(row.id)
      ||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>128
      ||!UUID.test(row.actor_id)||!UUID.test(row.target_id)||!validTime(row.created_at))return {...fail('INVALID_SCHOOL_ADMIN_AUDIT_ROW'),row_index:index};
    if(ids.has(row.id))return {...fail('DUPLICATE_SCHOOL_ADMIN_AUDIT_ID'),row_index:index};
    if(profileSchool.get(row.actor_id)!==row.school_id||profileSchool.get(row.target_id)!==row.school_id)return {...fail('SCHOOL_ADMIN_AUDIT_PROFILE_LINK_REQUIRED'),row_index:index};
    let previousRole,assignedRole=null,requestId=null;
    if(row.action==='role_revoked'){
      if(!exact(row.details,['previous_role'])||!['council_member','school_admin'].includes(row.details.previous_role))return {...fail('INVALID_SCHOOL_ADMIN_AUDIT_DETAILS'),row_index:index};
      previousRole=row.details.previous_role;
    }else if(row.action==='role_granted'||row.action==='application_rejected'){
      if(!exact(row.details,['assigned_role','requested_role','request_id'])||!UUID.test(row.details.request_id)
        ||typeof row.details.requested_role!=='string'||row.details.requested_role.length<5||row.details.requested_role.length>160
        ||(row.action==='role_granted'&&!['council_member','school_admin'].includes(row.details.assigned_role))
        ||(row.action==='application_rejected'&&row.details.assigned_role!==null))return {...fail('INVALID_SCHOOL_ADMIN_AUDIT_DETAILS'),row_index:index};
      previousRole='student';
      assignedRole=row.details.assigned_role;
      requestId=row.details.request_id;
    }else return {...fail('UNSUPPORTED_SCHOOL_ADMIN_AUDIT_ACTION'),row_index:index};
    ids.add(row.id);
    mapped.push(Object.freeze({event_id:row.id,school_id:row.school_id,actor_id:row.actor_id,target_id:row.target_id,
      action:row.action,previous_role:previousRole,assigned_role:assignedRole,request_id:requestId,created_at:row.created_at}));
  }
  mapped.sort((a,b)=>a.event_id.localeCompare(b.event_id));
  return Object.freeze({ok:true,code:'SCHOOL_ADMIN_AUDIT_MAPPING_READY',rows:Object.freeze(mapped),live_import_authorized:false});
}
