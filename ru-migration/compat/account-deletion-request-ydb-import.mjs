import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const requestFields=['request_id','school_id','requester_id','target_id','target_role','reason_code','reason','status','reviewed_by','reviewed_at','review_note','created_at'];
const openFields=['target_id','request_id','school_id','created_at'];
const importCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};
function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','open','live_import_authorized'])||mapped.ok!==true||mapped.code!=='DELETION_REQUEST_MAPPING_READY'
    ||mapped.live_import_authorized!==false||!Array.isArray(mapped.rows)||mapped.rows.length>10000||!Array.isArray(mapped.open)||mapped.open.length>mapped.rows.length)
    return fail('INVALID_DELETION_REQUEST_IMPORT_PLAN');
  const ids=new Set(),requests=[],expectedOpen=new Map();
  for(const row of mapped.rows){
    if(!exact(row,requestFields)||!UUID.test(row.request_id)||(row.requester_id!==null&&!UUID.test(row.requester_id))
      ||(row.target_id!==null&&!UUID.test(row.target_id))
      ||typeof row.school_id!=='string'||!row.school_id.trim()||!['student','council_member'].includes(row.target_role)
      ||!['rules_violation','harassment','fake_account','spam','other'].includes(row.reason_code)
      ||typeof row.reason!=='string'||row.reason.trim().length<15||row.reason.length>500||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.reason)
      ||!['pending','approved','rejected','cancelled'].includes(row.status)
      ||(row.reviewed_by!==null&&!UUID.test(row.reviewed_by))||(row.reviewed_at!==null&&typeof row.reviewed_at!=='string')
      ||(row.review_note!==null&&(typeof row.review_note!=='string'||row.review_note.length>240||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.review_note)))
      ||typeof row.created_at!=='string')return fail('INVALID_DELETION_REQUEST_IMPORT_ROW');
    try{toYdbTimestamp(row.created_at);if(row.reviewed_at!==null)toYdbTimestamp(row.reviewed_at);}catch{return fail('INVALID_DELETION_REQUEST_IMPORT_ROW');}
    if(((row.requester_id===null||row.target_id===null)&&row.status==='pending')
      ||(row.status==='pending'&&(row.reviewed_by!==null||row.reviewed_at!==null||row.review_note!==null))
      ||(row.reviewed_at===null&&row.reviewed_by!==null))return fail('INVALID_DELETION_REQUEST_IMPORT_STATE');
    if(ids.has(row.request_id))return fail('DUPLICATE_DELETION_REQUEST_IMPORT_ID');ids.add(row.request_id);requests.push(Object.freeze({...row}));
    if(row.status==='pending'){
      if(expectedOpen.has(row.target_id))return fail('DUPLICATE_OPEN_DELETION_REQUEST_IMPORT');
      expectedOpen.set(row.target_id,row);
    }
  }
  const openByTarget=new Map();
  for(const row of mapped.open){
    if(!exact(row,openFields)||!UUID.test(row.target_id)||!UUID.test(row.request_id)||typeof row.school_id!=='string'||!row.school_id.trim()||typeof row.created_at!=='string')
      return fail('INVALID_DELETION_REQUEST_OPEN_ROW');
    try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_DELETION_REQUEST_OPEN_ROW');}
    const expected=expectedOpen.get(row.target_id);
    if(!expected||expected.request_id!==row.request_id||expected.school_id!==row.school_id||expected.created_at!==row.created_at||openByTarget.has(row.target_id))
      return fail('DELETION_REQUEST_OPEN_PLAN_MISMATCH');
    openByTarget.set(row.target_id,Object.freeze({...row}));
  }
  if(openByTarget.size!==expectedOpen.size)return fail('DELETION_REQUEST_OPEN_PLAN_MISMATCH');
  requests.sort((a,b)=>a.request_id.localeCompare(b.request_id));
  return {ok:true,requests,openByTarget};
}

// Transactional target-only writer. It preserves requests and rebuilds pending
// locks, but intentionally creates no deletion job and deactivates no profile.
export function createAccountDeletionRequestYdbImporter(sql,{batchSize=250}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>500)throw new RangeError('invalid deletion request batch size');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid deletion request query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  const verifyProfile=async(tx,id,school)=>{
    const found=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${id} AND school_id = ${school} LIMIT 2;`);
    if(found.length!==1)abort('DELETION_REQUEST_TARGET_PROFILE_MISSING_OR_CONFLICT');
  };
  const importChunk=async(plan)=>{
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0,openInserted=0,openUnchanged=0;
      for(const row of plan.requests){
        for(const id of [row.requester_id,row.target_id])if(id!==null)await verifyProfile(tx,id,row.school_id);
        if(row.reviewed_by!==null)await verifyProfile(tx,row.reviewed_by,row.school_id);
        const existing=rows(await tx`SELECT request_id FROM fam_account_deletion_requests WHERE request_id = ${row.request_id} LIMIT 2;`);
        if(existing.length>1)abort('DELETION_REQUEST_TARGET_DUPLICATE');
        const created=toYdbTimestamp(row.created_at),reviewed=row.reviewed_at===null?null:toYdbTimestamp(row.reviewed_at);
        if(existing.length){
          const same=rows(await tx`SELECT school_id = ${row.school_id} AS exact_school,
            ((requester_id IS NULL AND ${row.requester_id===null}) OR requester_id = CAST(${row.requester_id??''} AS Utf8?)) AS exact_requester,
            ((target_id IS NULL AND ${row.target_id===null}) OR target_id = CAST(${row.target_id??''} AS Utf8?)) AS exact_target,
            target_role = ${row.target_role} AS exact_role,reason_code = ${row.reason_code} AS exact_reason_code,
            reason = ${row.reason} AS exact_reason,status = ${row.status} AS exact_status,
            ((reviewed_by IS NULL AND ${row.reviewed_by===null}) OR reviewed_by = CAST(${row.reviewed_by??''} AS Utf8?)) AS exact_reviewer,
            ((reviewed_at IS NULL AND ${reviewed===null}) OR reviewed_at = CAST(${reviewed??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)) AS exact_reviewed,
            ((review_note IS NULL AND ${row.review_note===null}) OR review_note = CAST(${row.review_note??''} AS Utf8?)) AS exact_note,
            created_at = CAST(${created} AS Timestamp) AS exact_created
            FROM fam_account_deletion_requests WHERE request_id = ${row.request_id} LIMIT 2;`);
          if(same.length!==1||Object.values(same[0]).some(value=>value!==true))abort('DELETION_REQUEST_TARGET_CONFLICT');
          unchanged++;
        }else{
          await tx`INSERT INTO fam_account_deletion_requests (request_id,school_id,requester_id,target_id,target_role,reason_code,reason,status,reviewed_by,reviewed_at,review_note,created_at)
            VALUES (${row.request_id},${row.school_id},
              IF(${row.requester_id===null},CAST(NULL AS Utf8?),CAST(${row.requester_id??''} AS Utf8?)),
              IF(${row.target_id===null},CAST(NULL AS Utf8?),CAST(${row.target_id??''} AS Utf8?)),
              ${row.target_role},${row.reason_code},${row.reason},${row.status},
              IF(${row.reviewed_by===null},CAST(NULL AS Utf8?),CAST(${row.reviewed_by??''} AS Utf8?)),
              IF(${reviewed===null},CAST(NULL AS Timestamp?),CAST(${reviewed??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)),
              IF(${row.review_note===null},CAST(NULL AS Utf8?),CAST(${row.review_note??''} AS Utf8?)),Unwrap(CAST(${created} AS Timestamp)));`;
          const confirmed=rows(await tx`SELECT request_id FROM fam_account_deletion_requests WHERE request_id = ${row.request_id} LIMIT 2;`);
          if(confirmed.length!==1)throw Error('deletion request import postcondition failed');
          inserted++;
        }
      }
      for(const targetId of new Set(plan.requests.map(row=>row.target_id).filter(Boolean))){
        const open=plan.openByTarget.get(targetId);
        const existing=rows(await tx`SELECT request_id,school_id FROM fam_account_deletion_open WHERE target_id = ${targetId} LIMIT 2;`);
        if(existing.length>1)abort('DELETION_REQUEST_OPEN_TARGET_DUPLICATE');
        if(existing.length){
          if(!open)abort('DELETION_REQUEST_OPEN_UNEXPECTED_CONFLICT');
          const same=rows(await tx`SELECT request_id = ${open.request_id} AS exact_request,school_id = ${open.school_id} AS exact_school,
            created_at = CAST(${toYdbTimestamp(open.created_at)} AS Timestamp) AS exact_created
            FROM fam_account_deletion_open WHERE target_id = ${targetId} LIMIT 2;`);
          if(same.length!==1||Object.values(same[0]).some(value=>value!==true))abort('DELETION_REQUEST_OPEN_TARGET_CONFLICT');openUnchanged++;
        }else if(open){
          await tx`INSERT INTO fam_account_deletion_open (target_id,request_id,school_id,created_at)
            VALUES (${targetId},${open.request_id},${open.school_id},Unwrap(CAST(${toYdbTimestamp(open.created_at)} AS Timestamp)));`;openInserted++;
          const confirmed=rows(await tx`SELECT request_id,school_id,created_at = CAST(${toYdbTimestamp(open.created_at)} AS Timestamp) AS exact_created
            FROM fam_account_deletion_open WHERE target_id = ${targetId} LIMIT 2;`);
          if(confirmed.length!==1||confirmed[0].request_id!==open.request_id||confirmed[0].school_id!==open.school_id||confirmed[0].exact_created!==true)
            throw Error('deletion request open-key postcondition failed');
        }
      }
      return {ok:true,code:'DELETION_REQUEST_BATCH_IMPORTED',inserted,unchanged,open_inserted:openInserted,open_unchanged:openUnchanged,live_import_authorized:false};
    });}catch(error){return fail(importCode(error)??'DELETION_REQUEST_IMPORT_ROLLED_BACK');}
  };
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    // A target's history and its pending lock must be handled together.
    const groups=new Map();
    for(const row of plan.requests){
      const key=row.target_id===null?'request:'+row.request_id:'target:'+row.target_id;
      const group=groups.get(key)??[];group.push(row);groups.set(key,group);
    }
    if([...groups.values()].some(group=>group.length>500))return fail('DELETION_REQUEST_TARGET_HISTORY_TOO_LARGE');
    const batches=[];let batch=[];
    for(const group of groups.values()){
      if(batch.length&&batch.length+group.length>batchSize){batches.push(batch);batch=[];}
      batch.push(...group);
    }
    if(batch.length)batches.push(batch);
    const totals={inserted:0,unchanged:0,open_inserted:0,open_unchanged:0};
    let completed=0;
    for(const chunk of batches){
      const openByTarget=new Map(chunk.flatMap(row=>plan.openByTarget.has(row.target_id)?[[row.target_id,plan.openByTarget.get(row.target_id)]]:[]));
      const result=await importChunk({requests:chunk,openByTarget});
      if(!result.ok)return completed?Object.freeze({...result,...totals,completed_requests:completed}):result;
      for(const key of Object.keys(totals))totals[key]+=result[key];
      completed+=chunk.length;
    }
    return {ok:true,code:'DELETION_REQUEST_BATCH_IMPORTED',...totals,live_import_authorized:false};
  }});
}
