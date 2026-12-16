import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASONS=new Set(['rules_violation','harassment','fake_account','spam','other']);
const STATUSES=new Set(['pending','approved','rejected','cancelled']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const validTime=value=>{if(typeof value!=='string')return false;try{toYdbTimestamp(value);return true;}catch{return false;}};

// Copies reviewed deletion requests only. A source `processing` row may have
// already begun destructive work, so it blocks until an operator reconciles it.
export function mapLegacyAccountDeletionRequests(sourceRows,{profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles))return fail('INVALID_DELETION_REQUEST_INPUT');
  const profileSchool=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)||typeof profile.school_id!=='string'||!profile.school_id.trim()
      ||profileSchool.has(profile.user_id))return fail('INVALID_DELETION_REQUEST_PROFILES');
    profileSchool.set(profile.user_id,profile.school_id);
  }
  const ids=new Set(),openTargets=new Set(),rows=[],open=[];
  for(let index=0;index<sourceRows.length;index++){
    const row=sourceRows[index];
    if(!exact(row,['id','school_id','requester_id','target_id','target_role','reason_code','reason','status','reviewer_id','reviewed_at','review_note','created_at'])
      ||!UUID.test(row.id)||typeof row.school_id!=='string'||!row.school_id.trim()
      ||(row.requester_id!==null&&!UUID.test(row.requester_id))||(row.target_id!==null&&!UUID.test(row.target_id))
      ||!['student','council_member'].includes(row.target_role)||!REASONS.has(row.reason_code)
      ||typeof row.reason!=='string'||row.reason.trim().length<15||row.reason.length>500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.reason)
      ||!['pending','processing','approved','rejected','cancelled'].includes(row.status)
      ||(row.reviewer_id!==null&&!UUID.test(row.reviewer_id))||(row.reviewed_at!==null&&!validTime(row.reviewed_at))
      ||(row.review_note!==null&&(typeof row.review_note!=='string'||row.review_note.length>240||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.review_note)))
      ||!validTime(row.created_at))return {...fail('INVALID_DELETION_REQUEST_ROW'),row_index:index};
    if(row.status==='processing')return {...fail('DELETION_PROCESSING_REQUIRES_RECONCILIATION'),row_index:index};
    if((row.requester_id===null||row.target_id===null)&&row.status==='pending')return {...fail('ACTIVE_DELETION_REQUEST_ACTOR_REQUIRED'),row_index:index};
    if(row.status==='pending'&&(row.reviewer_id!==null||row.reviewed_at!==null||row.review_note!==null))return {...fail('INVALID_PENDING_DELETION_REVIEW_STATE'),row_index:index};
    if(row.reviewed_at===null&&row.reviewer_id!==null)return {...fail('INVALID_DELETION_REVIEW_STATE'),row_index:index};
    if(ids.has(row.id))return {...fail('DUPLICATE_DELETION_REQUEST_ID'),row_index:index};
    if((row.requester_id!==null&&profileSchool.get(row.requester_id)!==row.school_id)
      ||(row.target_id!==null&&profileSchool.get(row.target_id)!==row.school_id))
      return {...fail('DELETION_REQUEST_PROFILE_LINK_REQUIRED'),row_index:index};
    if(row.reviewer_id!==null&&profileSchool.get(row.reviewer_id)!==row.school_id)return {...fail('DELETION_REQUEST_REVIEWER_LINK_REQUIRED'),row_index:index};
    ids.add(row.id);
    const mapped=Object.freeze({request_id:row.id,school_id:row.school_id,requester_id:row.requester_id,target_id:row.target_id,
      target_role:row.target_role,reason_code:row.reason_code,reason:row.reason,status:row.status,reviewed_by:row.reviewer_id,
      reviewed_at:row.reviewed_at,review_note:row.review_note,created_at:row.created_at});
    rows.push(mapped);
    if(row.status==='pending'){
      if(openTargets.has(row.target_id))return {...fail('DUPLICATE_OPEN_DELETION_REQUEST'),row_index:index};
      openTargets.add(row.target_id);open.push(Object.freeze({target_id:row.target_id,request_id:row.id,school_id:row.school_id,created_at:row.created_at}));
    }
  }
  rows.sort((a,b)=>a.request_id.localeCompare(b.request_id));open.sort((a,b)=>a.target_id.localeCompare(b.target_id));
  return Object.freeze({ok:true,code:'DELETION_REQUEST_MAPPING_READY',rows:Object.freeze(rows),open:Object.freeze(open),live_import_authorized:false});
}
