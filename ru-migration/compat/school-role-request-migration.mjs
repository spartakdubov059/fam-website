import {createHash} from 'node:crypto';
import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAMESPACE=Buffer.from('9f10e1a15e935a5a9ed6c4a03e7d98a1','hex');
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const validTime=value=>{if(typeof value!=='string')return false;try{toYdbTimestamp(value);return true;}catch{return false;}};
function deterministicEventId(requestId,kind){
  const hash=createHash('sha1').update(NAMESPACE).update(`${requestId}:${kind}`).digest();
  hash[6]=(hash[6]&0x0f)|0x50;hash[8]=(hash[8]&0x3f)|0x80;
  const hex=hash.subarray(0,16).toString('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function mapRole(note){
  if(note==='Администратор')return 'school_admin';
  if(note==='Участник Ученического совета'||note==='Член Ученического совета')return 'council_member';
  return null;
}

// Translates legacy requests without copying free-form notes or granting a
// role. Every source request becomes a history event; the latest per account
// is also retained in the RU active-request projection.
export function mapLegacySchoolRoleRequests(sourceRows,{profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles))return fail('INVALID_SCHOOL_ROLE_REQUEST_INPUT');
  const byUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','issuer','subject','school_id'])||!UUID.test(profile.user_id)
      ||typeof profile.issuer!=='string'||profile.issuer!=='https://login.yandex.ru'
      ||typeof profile.subject!=='string'||!/^\d{1,40}$/.test(profile.subject)
      ||typeof profile.school_id!=='string'||!profile.school_id.trim()||byUser.has(profile.user_id))return fail('INVALID_SCHOOL_ROLE_REQUEST_PROFILES');
    byUser.set(profile.user_id,profile);
  }
  const ids=new Set(),mapped=[],history=[];
  for(let index=0;index<sourceRows.length;index++){
    const row=sourceRows[index];
    if(!exact(row,['id','user_id','school_id','applicant_note','status','created_at','review_started_by','review_started_at','reviewed_by','reviewed_at','review_note'])
      ||!UUID.test(row.id)||!UUID.test(row.user_id)||typeof row.school_id!=='string'||!row.school_id.trim()
      ||typeof row.applicant_note!=='string'||row.applicant_note.length<5||row.applicant_note.length>160
      ||!['pending','reviewing','approved','rejected'].includes(row.status)||!validTime(row.created_at)
      ||(row.review_started_by!==null&&!UUID.test(row.review_started_by))||(row.review_started_at!==null&&!validTime(row.review_started_at))
      ||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))||(row.reviewed_at!==null&&!validTime(row.reviewed_at))
      ||(row.review_note!==null&&(typeof row.review_note!=='string'||row.review_note.length>240||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.review_note))))
      return {...fail('INVALID_SCHOOL_ROLE_REQUEST_ROW'),row_index:index};
    if(ids.has(row.id))return {...fail('DUPLICATE_SCHOOL_ROLE_REQUEST_ID'),row_index:index};
    const applicant=byUser.get(row.user_id);
    if(!applicant||applicant.school_id!==row.school_id)return {...fail('SCHOOL_ROLE_REQUEST_APPLICANT_LINK_REQUIRED'),row_index:index};
    const requestedRole=mapRole(row.applicant_note);
    if(!requestedRole)return {...fail('UNSUPPORTED_SCHOOL_ROLE_REQUEST_NOTE'),row_index:index};
    for(const reviewerId of [row.review_started_by,row.reviewed_by])if(reviewerId!==null){
      const reviewer=byUser.get(reviewerId);if(!reviewer||reviewer.school_id!==row.school_id)return {...fail('SCHOOL_ROLE_REQUEST_REVIEWER_LINK_REQUIRED'),row_index:index};
    }
    if(row.status==='pending'&&(row.review_started_by!==null||row.review_started_at!==null||row.reviewed_by!==null||row.reviewed_at!==null))
      return {...fail('INVALID_PENDING_SCHOOL_ROLE_REVIEW_STATE'),row_index:index};
    if(row.status==='reviewing'&&(row.review_started_at===null||row.reviewed_by!==null||row.reviewed_at!==null))
      return {...fail('INVALID_ACTIVE_SCHOOL_ROLE_REVIEW_STATE'),row_index:index};
    if(['approved','rejected'].includes(row.status)&&row.reviewed_at===null&&row.reviewed_by!==null)
      return {...fail('INVALID_TERMINAL_SCHOOL_ROLE_REVIEW_STATE'),row_index:index};
    if(row.review_note!==null&&(!row.reviewed_at||!row.reviewed_by||!['approved','rejected'].includes(row.status)))
      return {...fail('REVIEW_NOTE_WITHOUT_REVIEW_AUDIT_LINK'),row_index:index};
    ids.add(row.id);
    const request=Object.freeze({issuer:applicant.issuer,subject:applicant.subject,request_id:row.id,user_id:row.user_id,
      school_id:row.school_id,requested_role:requestedRole,status:row.status,review_started_by:row.review_started_by,
      review_started_at:row.review_started_at,reviewed_by:row.reviewed_by,reviewed_at:row.reviewed_at,review_note:row.review_note,created_at:row.created_at});
    mapped.push(request);
    history.push(Object.freeze({event_id:row.id,request_id:row.id,school_id:row.school_id,actor_id:row.user_id,
      requested_role:requestedRole,action:'submitted',status:'pending',review_note:null,created_at:row.created_at}));
    if(row.review_started_at&&row.review_started_by)history.push(Object.freeze({event_id:deterministicEventId(row.id,'review_started'),
      request_id:row.id,school_id:row.school_id,actor_id:row.review_started_by,requested_role:requestedRole,
      action:'review_started',status:'reviewing',review_note:null,created_at:row.review_started_at}));
    if(row.reviewed_at&&row.reviewed_by)history.push(Object.freeze({event_id:deterministicEventId(row.id,'reviewed'),
      request_id:row.id,school_id:row.school_id,actor_id:row.reviewed_by,requested_role:requestedRole,
      action:row.status,status:row.status,review_note:row.review_note,created_at:row.reviewed_at}));
  }
  const latest=new Map();
  for(const request of mapped){
    const key=`${request.issuer}\0${request.subject}`,current=latest.get(key);
    const at=toYdbTimestamp(request.created_at),currentAt=current?toYdbTimestamp(current.created_at):null;
    if(!current||at>currentAt||(at===currentAt&&request.request_id>current.request_id))latest.set(key,request);
  }
  const requests=[...latest.values()].sort((a,b)=>a.issuer.localeCompare(b.issuer)||a.subject.localeCompare(b.subject));
  history.sort((a,b)=>a.event_id.localeCompare(b.event_id));
  return Object.freeze({ok:true,code:'SCHOOL_ROLE_REQUEST_MAPPING_READY',requests:Object.freeze(requests),
    history:Object.freeze(history),source_request_count:sourceRows.length,live_import_authorized:false});
}
