import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const requestFields=['issuer','subject','request_id','user_id','school_id','requested_role','status','review_started_by','review_started_at','reviewed_by','reviewed_at','review_note','created_at'];
const historyFields=['event_id','request_id','school_id','actor_id','requested_role','action','status','review_note','created_at'];
const statuses=new Set(['pending','reviewing','approved','rejected']);
function prepare(mapped){
  if(!exact(mapped,['ok','code','requests','history','source_request_count','live_import_authorized'])||mapped.ok!==true
    ||mapped.code!=='SCHOOL_ROLE_REQUEST_MAPPING_READY'||mapped.live_import_authorized!==false
    ||!Number.isSafeInteger(mapped.source_request_count)||mapped.source_request_count<0||mapped.source_request_count>10000
    ||!Array.isArray(mapped.requests)||mapped.requests.length>mapped.source_request_count||!Array.isArray(mapped.history)||mapped.history.length>30000)
    return fail('INVALID_SCHOOL_ROLE_REQUEST_IMPORT_PLAN');
  const identities=new Set(),requestIds=new Set(),requests=[];
  for(const row of mapped.requests){
    if(!exact(row,requestFields)||row.issuer!=='https://login.yandex.ru'||typeof row.subject!=='string'||!/^\d{1,40}$/.test(row.subject)
      ||!UUID.test(row.request_id)||!UUID.test(row.user_id)||typeof row.school_id!=='string'||!row.school_id.trim()
      ||!['council_member','school_admin'].includes(row.requested_role)||!statuses.has(row.status)
      ||(row.review_started_by!==null&&!UUID.test(row.review_started_by))||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))
      ||(row.review_started_at!==null&&typeof row.review_started_at!=='string')||(row.reviewed_at!==null&&typeof row.reviewed_at!=='string')
      ||(row.review_note!==null&&(typeof row.review_note!=='string'||row.review_note.length>240||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.review_note)))
      ||typeof row.created_at!=='string')return fail('INVALID_SCHOOL_ROLE_REQUEST_IMPORT_ROW');
    try{toYdbTimestamp(row.created_at);if(row.review_started_at!==null)toYdbTimestamp(row.review_started_at);if(row.reviewed_at!==null)toYdbTimestamp(row.reviewed_at);}catch{return fail('INVALID_SCHOOL_ROLE_REQUEST_IMPORT_ROW');}
    const identity=`${row.issuer}\0${row.subject}`;if(identities.has(identity)||requestIds.has(row.request_id))return fail('DUPLICATE_SCHOOL_ROLE_REQUEST_IMPORT');
    identities.add(identity);requestIds.add(row.request_id);requests.push(Object.freeze({...row}));
  }
  const eventIds=new Set(),history=[],historyByRequest=new Map();
  for(const row of mapped.history){
    if(!exact(row,historyFields)||!UUID.test(row.event_id)||!UUID.test(row.request_id)||typeof row.school_id!=='string'||!row.school_id.trim()
      ||!UUID.test(row.actor_id)||!['council_member','school_admin'].includes(row.requested_role)
      ||!['submitted','review_started','approved','rejected'].includes(row.action)||!statuses.has(row.status)||typeof row.created_at!=='string')
      return fail('INVALID_SCHOOL_ROLE_REQUEST_HISTORY_ROW');
    if((row.review_note!==null&&(typeof row.review_note!=='string'||row.review_note.length>240||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.review_note)))
      ||(row.review_note!==null&&!['approved','rejected'].includes(row.action)))return fail('INVALID_SCHOOL_ROLE_REQUEST_HISTORY_ROW');
    try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_SCHOOL_ROLE_REQUEST_HISTORY_ROW');}
    if((row.action==='submitted'&&row.status!=='pending')||(row.action==='review_started'&&row.status!=='reviewing')
      ||(row.action==='approved'&&row.status!=='approved')||(row.action==='rejected'&&row.status!=='rejected')
      ||(row.action==='submitted'&&row.event_id!==row.request_id))return fail('INVALID_SCHOOL_ROLE_REQUEST_HISTORY_TRANSITION');
    if(eventIds.has(row.event_id))return fail('DUPLICATE_SCHOOL_ROLE_REQUEST_HISTORY_ID');eventIds.add(row.event_id);history.push(Object.freeze({...row}));
    const group=historyByRequest.get(row.request_id)??[];group.push(row);historyByRequest.set(row.request_id,group);
  }
  if(historyByRequest.size!==mapped.source_request_count)return fail('INCOMPLETE_SCHOOL_ROLE_REQUEST_HISTORY');
  for(const [requestId,events] of historyByRequest){
    const submitted=events.filter(row=>row.action==='submitted');
    if(submitted.length!==1||events.some(row=>row.school_id!==submitted[0].school_id||row.requested_role!==submitted[0].requested_role))
      return fail('INCONSISTENT_SCHOOL_ROLE_REQUEST_HISTORY');
    if(events.filter(row=>row.action==='approved'||row.action==='rejected').length>1
      ||events.filter(row=>row.action==='review_started').length>1)return fail('DUPLICATE_SCHOOL_ROLE_REQUEST_HISTORY_TRANSITION');
    if(events.some(row=>row.request_id!==requestId))return fail('INCONSISTENT_SCHOOL_ROLE_REQUEST_HISTORY');
  }
  for(const request of requests)if(!historyByRequest.has(request.request_id))return fail('SCHOOL_ROLE_REQUEST_WITHOUT_HISTORY');
  const activeByIdentity=new Set();
  for(const row of requests)if(row.status==='pending'||row.status==='reviewing'){
    const key=`${row.issuer}\0${row.subject}`;if(activeByIdentity.has(key))return fail('DUPLICATE_ACTIVE_SCHOOL_ROLE_REQUEST');activeByIdentity.add(key);
  }
  requests.sort((a,b)=>a.issuer.localeCompare(b.issuer)||a.subject.localeCompare(b.subject));
  history.sort((a,b)=>a.event_id.localeCompare(b.event_id));
  return {ok:true,requests,history};
}
const importCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};

// Transactional target-only writer. It preserves request state and audit
// history, but never changes profile roles or imports free-form decision notes.
export function createSchoolRoleRequestYdbImporter(sql,{batchSize=250}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>250)throw new RangeError('invalid school role request batch size');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid school role request query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  const verifyProfile=async(tx,{userId,issuer,subject,schoolId})=>{
    const found=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject} AND user_id = ${userId} AND school_id = ${schoolId} LIMIT 2;`);
    if(found.length!==1)abort('SCHOOL_ROLE_REQUEST_TARGET_PROFILE_MISSING_OR_CONFLICT');
  };
  const importChunk=async(plan,sourceRequestCount)=>{
    try{return await sql.begin(async tx=>{
      let requestInserted=0,requestUnchanged=0,historyInserted=0,historyUnchanged=0;
      const requestById=new Map(plan.requests.map(row=>[row.request_id,row]));
      for(const row of plan.history){
        const request=requestById.get(row.request_id);
        const profile=request&&row.actor_id===request.user_id
          ?{userId:row.actor_id,issuer:request.issuer,subject:request.subject,schoolId:row.school_id}
          :null;
        if(profile)await verifyProfile(tx,profile);
        else{
          const found=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${row.actor_id} AND school_id = ${row.school_id} LIMIT 2;`);
          if(found.length!==1)abort('SCHOOL_ROLE_REQUEST_AUDIT_ACTOR_MISSING_OR_CONFLICT');
        }
        const existing=rows(await tx`SELECT event_id FROM fam_school_role_request_audit WHERE event_id = ${row.event_id} LIMIT 2;`);
        if(existing.length>1)abort('SCHOOL_ROLE_REQUEST_AUDIT_TARGET_DUPLICATE');
        if(existing.length){
          const same=rows(await tx`SELECT request_id = ${row.request_id} AS exact_request,school_id = ${row.school_id} AS exact_school,
            actor_id = ${row.actor_id} AS exact_actor,requested_role = ${row.requested_role} AS exact_role,
            action = ${row.action} AS exact_action,status = ${row.status} AS exact_status,
            ((review_note IS NULL AND ${row.review_note===null}) OR review_note = CAST(${row.review_note??''} AS Utf8?)) AS exact_note,
            created_at = CAST(${toYdbTimestamp(row.created_at)} AS Timestamp) AS exact_created
            FROM fam_school_role_request_audit WHERE event_id = ${row.event_id} LIMIT 2;`);
          if(same.length!==1||Object.values(same[0]).some(value=>value!==true))abort('SCHOOL_ROLE_REQUEST_AUDIT_TARGET_CONFLICT');
          historyUnchanged++;continue;
        }
        await tx`INSERT INTO fam_school_role_request_audit (event_id,request_id,school_id,actor_id,requested_role,action,status,review_note,created_at)
          VALUES (${row.event_id},${row.request_id},${row.school_id},${row.actor_id},${row.requested_role},${row.action},${row.status},
            IF(${row.review_note===null},CAST(NULL AS Utf8?),CAST(${row.review_note??''} AS Utf8?)),Unwrap(CAST(${toYdbTimestamp(row.created_at)} AS Timestamp)));`;
        historyInserted++;
      }
      for(const row of plan.requests){
        await verifyProfile(tx,{userId:row.user_id,issuer:row.issuer,subject:row.subject,schoolId:row.school_id});
        for(const actorId of [row.review_started_by,row.reviewed_by])if(actorId!==null){
          const reviewer=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${actorId} AND school_id = ${row.school_id} LIMIT 2;`);
          if(reviewer.length!==1)abort('SCHOOL_ROLE_REQUEST_REVIEWER_MISSING_OR_CONFLICT');
        }
        const existing=rows(await tx`SELECT request_id FROM fam_school_role_requests WHERE issuer = ${row.issuer} AND subject = ${row.subject} LIMIT 2;`);
        if(existing.length>1)abort('SCHOOL_ROLE_REQUEST_TARGET_DUPLICATE');
        if(existing.length){
          const exactRow=rows(await tx`SELECT request_id = ${row.request_id} AS exact_id,user_id = ${row.user_id} AS exact_user,
            school_id = ${row.school_id} AS exact_school,requested_role = ${row.requested_role} AS exact_role,status = ${row.status} AS exact_status,
            ((review_started_by IS NULL AND ${row.review_started_by===null}) OR review_started_by = CAST(${row.review_started_by??''} AS Utf8?)) AS exact_started_by,
            ((review_started_at IS NULL AND ${row.review_started_at===null}) OR review_started_at = CAST(${row.review_started_at===null?'1970-01-01T00:00:00.000000Z':toYdbTimestamp(row.review_started_at)} AS Timestamp?)) AS exact_started_at,
            ((reviewed_by IS NULL AND ${row.reviewed_by===null}) OR reviewed_by = CAST(${row.reviewed_by??''} AS Utf8?)) AS exact_reviewed_by,
            ((reviewed_at IS NULL AND ${row.reviewed_at===null}) OR reviewed_at = CAST(${row.reviewed_at===null?'1970-01-01T00:00:00.000000Z':toYdbTimestamp(row.reviewed_at)} AS Timestamp?)) AS exact_reviewed_at,
            ((review_note IS NULL AND ${row.review_note===null}) OR review_note = CAST(${row.review_note??''} AS Utf8?)) AS exact_note,
            created_at = CAST(${toYdbTimestamp(row.created_at)} AS Timestamp) AS exact_created
            FROM fam_school_role_requests WHERE issuer = ${row.issuer} AND subject = ${row.subject} LIMIT 2;`);
          if(exactRow.length!==1||Object.values(exactRow[0]).some(value=>value!==true))abort('SCHOOL_ROLE_REQUEST_TARGET_CONFLICT');
          requestUnchanged++;continue;
        }
        const startedAt=row.review_started_at===null?null:toYdbTimestamp(row.review_started_at);
        const reviewedAt=row.reviewed_at===null?null:toYdbTimestamp(row.reviewed_at);
        await tx`INSERT INTO fam_school_role_requests (issuer,subject,request_id,user_id,school_id,requested_role,status,
          review_started_by,review_started_at,reviewed_by,reviewed_at,review_note,created_at)
          VALUES (${row.issuer},${row.subject},${row.request_id},${row.user_id},${row.school_id},${row.requested_role},${row.status},
            IF(${row.review_started_by===null},CAST(NULL AS Utf8?),CAST(${row.review_started_by??''} AS Utf8?)),
            IF(${startedAt===null},CAST(NULL AS Timestamp?),CAST(${startedAt??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)),
            IF(${row.reviewed_by===null},CAST(NULL AS Utf8?),CAST(${row.reviewed_by??''} AS Utf8?)),
            IF(${reviewedAt===null},CAST(NULL AS Timestamp?),CAST(${reviewedAt??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)),
            IF(${row.review_note===null},CAST(NULL AS Utf8?),CAST(${row.review_note??''} AS Utf8?)),Unwrap(CAST(${toYdbTimestamp(row.created_at)} AS Timestamp)));`;
        const confirmed=rows(await tx`SELECT request_id FROM fam_school_role_requests WHERE issuer = ${row.issuer} AND subject = ${row.subject} LIMIT 2;`);
        if(confirmed.length!==1||confirmed[0].request_id!==row.request_id)throw Error('school role request postcondition failed');requestInserted++;
      }
      return {ok:true,code:'SCHOOL_ROLE_REQUEST_BATCH_IMPORTED',requests_inserted:requestInserted,requests_unchanged:requestUnchanged,
        history_inserted:historyInserted,history_unchanged:historyUnchanged,source_request_count:sourceRequestCount,live_import_authorized:false};
    });}catch(error){return fail(importCode(error)??'SCHOOL_ROLE_REQUEST_IMPORT_ROLLED_BACK');}
  };
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.requests.length&&!plan.history.length)return fail('EMPTY_SCHOOL_ROLE_REQUEST_IMPORT');
    const groups=new Map();
    for(const row of plan.history){const group=groups.get(row.request_id)??[];group.push(row);groups.set(row.request_id,group);}
    const requests=new Map(plan.requests.map(row=>[row.request_id,row]));
    const ids=[...groups.keys()].sort();
    const totals={requests_inserted:0,requests_unchanged:0,history_inserted:0,history_unchanged:0};
    let completed=0;
    for(let offset=0;offset<ids.length;offset+=batchSize){
      const chunk=ids.slice(offset,offset+batchSize);
      const result=await importChunk({requests:chunk.flatMap(id=>requests.has(id)?[requests.get(id)]:[]),history:chunk.flatMap(id=>groups.get(id))},chunk.length);
      if(!result.ok)return Object.freeze({...result,...totals,completed_source_requests:completed});
      for(const key of Object.keys(totals))totals[key]+=result[key];
      completed+=chunk.length;
    }
    return {ok:true,code:'SCHOOL_ROLE_REQUEST_BATCH_IMPORTED',...totals,source_request_count:completed,live_import_authorized:false};
  }});
}
