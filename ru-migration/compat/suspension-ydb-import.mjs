import {toYdbTimestamp} from './notification-read-ydb-import.mjs';
import {legacySuspensionAuditDigest} from './suspension-migration.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const targetFields=['school_id','target_id','suspension_id','target_role','duration_hours','reason','status','issued_by',
  'created_at','expires_at','lifted_by','lifted_at','lift_reason'];
const auditFields=['event_id','school_id','target_id','actor_id','suspension_id','action','duration_hours','reason','expires_at','created_at'];
const auditReviewFields=['source_id','source_sha256','decision','reason_code','reviewed_by','reviewed_at'];
const auditExcludeReasons=new Set(['privacy_review_exclusion','actor_unavailable','history_not_necessary']);
const importCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};
const timestampMicros=value=>{const normalized=toYdbTimestamp(value),fraction=/\.(\d{6})Z$/.exec(normalized)?.[1]??'000000';return BigInt(Date.parse(normalized))*1000n+BigInt(fraction.slice(3));};
function expectedAuditEvents(suspensionRows,reviews){
  if(!Array.isArray(reviews)||reviews.length!==suspensionRows.length)return null;
  const bySource=new Map();
  for(const review of reviews){
    if(!exact(review,auditReviewFields)||!UUID.test(review.source_id)||typeof review.source_sha256!=='string'
        ||!/^[a-f0-9]{64}$/.test(review.source_sha256)||!['retain','exclude'].includes(review.decision)
        ||(review.decision==='retain'&&review.reason_code!==null)
        ||(review.decision==='exclude'&&!auditExcludeReasons.has(review.reason_code))||!UUID.test(review.reviewed_by)
        ||bySource.has(review.source_id))return null;
    try{toYdbTimestamp(review.reviewed_at);}catch{return null;}
    bySource.set(review.source_id,review);
  }
  const events=[],excluded=[];
  for(const row of suspensionRows){
    const review=bySource.get(row.suspension_id);
    if(!review)return null;
    const source={id:row.suspension_id,school_id:row.school_id,target_id:row.target_id,issued_by:row.issued_by,
      target_role:row.target_role,duration_hours:row.duration_hours,reason:row.reason,status:row.status,
      expires_at:row.expires_at,lifted_at:row.lifted_at,lifted_by:row.lifted_by,lift_reason:row.lift_reason,created_at:row.created_at};
    try{if(timestampMicros(review.reviewed_at)<timestampMicros(source.created_at))return null;}catch{return null;}
    if(review.source_sha256!==legacySuspensionAuditDigest(source))return null;
    if(review.decision==='exclude'){
      excluded.push({source_id:row.suspension_id,reason_code:review.reason_code});
      continue;
    }
    if(row.issued_by===null||(row.status==='lifted'&&row.lifted_by===null))return null;
    events.push({event_id:`legacy:${row.suspension_id}:issued`,school_id:row.school_id,target_id:row.target_id,
      actor_id:row.issued_by,suspension_id:row.suspension_id,action:'issued',duration_hours:row.duration_hours,
      reason:row.reason,expires_at:row.expires_at,created_at:row.created_at});
    if(row.status==='lifted')events.push({event_id:`legacy:${row.suspension_id}:lifted`,school_id:row.school_id,
      target_id:row.target_id,actor_id:row.lifted_by,suspension_id:row.suspension_id,action:'lifted',
      duration_hours:row.duration_hours,reason:row.reason,expires_at:row.expires_at,created_at:row.lifted_at});
  }
  if(bySource.size!==suspensionRows.length)return null;
  events.sort((a,b)=>a.event_id.localeCompare(b.event_id));excluded.sort((a,b)=>a.source_id.localeCompare(b.source_id));
  return {events,excluded};
}
function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','open','audit_events','audit_review','audit_excluded','snapshot_at','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='SUSPENSION_MAPPING_READY'||mapped.live_import_authorized!==false||!Array.isArray(mapped.rows)
      ||mapped.rows.length>10000||!Array.isArray(mapped.open)||mapped.open.length>mapped.rows.length)
    return fail('INVALID_SUSPENSION_IMPORT_PLAN');
  let snapshot;try{snapshot=toYdbTimestamp(mapped.snapshot_at);}catch{return fail('INVALID_SUSPENSION_IMPORT_PLAN');}
  const byId=new Map(),sourceIds=new Set(),active=new Map(),expectedOpen=new Map(),capturedRows=[];
  for(const row of mapped.rows){
    if(!exact(row,targetFields)||!UUID.test(row.target_id)||!UUID.test(row.suspension_id)||typeof row.school_id!=='string'
        ||!row.school_id.trim()||!['student','council_member'].includes(row.target_role)||![24,72,168].includes(row.duration_hours)
        ||typeof row.reason!=='string'||row.reason.length>400||row.reason.trim().length<15
        ||!['active','lifted','expired'].includes(row.status)||(row.issued_by!==null&&!UUID.test(row.issued_by))
        ||(row.lifted_by!==null&&!UUID.test(row.lifted_by))
        ||(row.lift_reason!==null&&(typeof row.lift_reason!=='string'||row.lift_reason.length>240))
        ||(row.status==='active'&&(row.lifted_at!==null||row.lifted_by!==null))
        ||(row.status!=='active'&&row.lifted_at===null))return fail('INVALID_SUSPENSION_IMPORT_ROW');
    try{toYdbTimestamp(row.created_at);toYdbTimestamp(row.expires_at);if(row.lifted_at!==null)toYdbTimestamp(row.lifted_at);}catch{return fail('INVALID_SUSPENSION_IMPORT_ROW');}
    const key=`${row.target_id}\0${row.suspension_id}`;
    if(byId.has(key)||sourceIds.has(row.suspension_id.toLowerCase()))return fail('DUPLICATE_SUSPENSION_IMPORT_ROW');
    const captured=Object.freeze({...row});
    byId.set(key,captured);sourceIds.add(row.suspension_id.toLowerCase());capturedRows.push(captured);
    if(row.status==='active'){
      const current=active.get(captured.target_id);if(current)return fail('DUPLICATE_ACTIVE_SUSPENSION');
      active.set(captured.target_id,captured);
      if(timestampMicros(captured.expires_at)>timestampMicros(mapped.snapshot_at))expectedOpen.set(captured.target_id,captured);
    }
  }
  const audit=expectedAuditEvents(mapped.rows,mapped.audit_review);
  if(!audit||JSON.stringify(mapped.audit_events)!==JSON.stringify(audit.events)
      ||JSON.stringify(mapped.audit_excluded)!==JSON.stringify(audit.excluded))return fail('INVALID_SUSPENSION_AUDIT_PLAN');
  const openByTarget=new Map();
  for(const row of mapped.open){
    if(!exact(row,['target_id','school_id','suspension_id','created_at'])||!UUID.test(row.target_id)
        ||!UUID.test(row.suspension_id)||typeof row.school_id!=='string'||!row.school_id.trim())return fail('INVALID_SUSPENSION_OPEN_PLAN');
    try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_SUSPENSION_OPEN_PLAN');}
    const expected=expectedOpen.get(row.target_id);
    if(openByTarget.has(row.target_id)||!expected||expected.suspension_id!==row.suspension_id
        ||expected.school_id!==row.school_id||expected.created_at!==row.created_at)return fail('SUSPENSION_OPEN_PLAN_MISMATCH');
    openByTarget.set(row.target_id,Object.freeze({...row}));
  }
  if(openByTarget.size!==expectedOpen.size)return fail('SUSPENSION_OPEN_PLAN_MISMATCH');
  return {ok:true,rows:Object.freeze(capturedRows),openByTarget,
    auditEvents:Object.freeze(audit.events.map(event=>Object.freeze({...event}))),
    auditReview:Object.freeze(mapped.audit_review.map(review=>Object.freeze({...review}))),
    auditExcluded:Object.freeze(audit.excluded.map(item=>Object.freeze({...item}))),snapshot};
}

// Imports reviewed source state and reconstructs only issue/lift audit events
// represented by source timestamps and actors; live_source access is absent.
export function createSuspensionYdbImporter(sql,{onError=()=>{}}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(typeof onError!=='function')throw new TypeError('suspension import error observer must be a function');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid suspension query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  const verifyAuditEvent=async(tx,event,created,expires)=>rows(await tx`SELECT school_id = ${event.school_id} AS exact_school,
    target_id = ${event.target_id} AS exact_target,actor_id = ${event.actor_id} AS exact_actor,
    suspension_id = ${event.suspension_id} AS exact_suspension,action = ${event.action} AS exact_action,
    duration_hours = CAST(${event.duration_hours} AS Uint32?) AS exact_duration,
    reason = CAST(${event.reason} AS Utf8?) AS exact_reason,expires_at = CAST(${expires} AS Timestamp?) AS exact_expiry,
    created_at = Unwrap(CAST(${created} AS Timestamp)) AS exact_created
    FROM fam_account_suspension_audit WHERE event_id = ${event.event_id} LIMIT 2;`);
  async function importChunk(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(plan.rows.length===0)return {ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted:0,unchanged:0,open_inserted:0,
      open_unchanged:0,audit_inserted:0,audit_unchanged:0,audit_reviewed:0,audit_excluded:0,audit_complete:true,
      live_import_authorized:false};
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0,openInserted=0,openUnchanged=0,auditInserted=0,auditUnchanged=0;
      const targetIds=new Set();
      for(const row of plan.rows){
        targetIds.add(row.target_id);
        const target=rows(await tx`SELECT school_id,role,active FROM fam_user_profiles WHERE user_id = ${row.target_id} LIMIT 2;`);
        if(target.length!==1||target[0].school_id!==row.school_id)abort('SUSPENSION_TARGET_PROFILE_MISSING_OR_CONFLICT');
        if(plan.openByTarget.get(row.target_id)?.suspension_id===row.suspension_id&&(target[0].active!==true||target[0].role!==row.target_role
            ||!row.issued_by||row.issued_by===row.target_id))abort('SUSPENSION_ACTIVE_AUTHORITY_REVIEW_REQUIRED');
        for(const actor of [row.issued_by,row.lifted_by])if(actor!==null){
          const linked=rows(await tx`SELECT school_id,role,active FROM fam_user_profiles WHERE user_id = ${actor} LIMIT 2;`);
          if(linked.length!==1||linked[0].school_id!==row.school_id)abort('SUSPENSION_ACTOR_PROFILE_MISSING_OR_CONFLICT');
          if(plan.openByTarget.get(row.target_id)?.suspension_id===row.suspension_id&&actor===row.issued_by
              &&(linked[0].active!==true||linked[0].role!=='school_admin'))abort('SUSPENSION_ACTIVE_AUTHORITY_REVIEW_REQUIRED');
        }
        // Only a new active source row conflicts with another live restriction.
        // Historical lifted/expired rows must remain importable alongside it.
        if(row.status==='active'){
          const activeRows=rows(await tx`SELECT suspension_id FROM fam_account_suspensions
            WHERE target_id = ${row.target_id} AND status = 'active' AND expires_at > Unwrap(CAST(${plan.snapshot} AS Timestamp)) LIMIT 2;`);
          if(activeRows.some(existing=>existing.suspension_id!==row.suspension_id))abort('SUSPENSION_TARGET_ALREADY_RESTRICTED');
        }
        const sameSourceId=rows(await tx`SELECT target_id FROM fam_account_suspensions WHERE suspension_id = ${row.suspension_id} LIMIT 2;`);
        if(sameSourceId.some(existing=>existing.target_id!==row.target_id))abort('SUSPENSION_SOURCE_ID_CONFLICT');
        const existing=rows(await tx`SELECT suspension_id FROM fam_account_suspensions WHERE target_id = ${row.target_id}
          AND suspension_id = ${row.suspension_id} LIMIT 2;`);
        if(existing.length>1)abort('SUSPENSION_TARGET_DUPLICATE');
        const created=toYdbTimestamp(row.created_at),expires=toYdbTimestamp(row.expires_at);
        const lifted=row.lifted_at===null?null:toYdbTimestamp(row.lifted_at);
        const same=rows(await tx`SELECT school_id = ${row.school_id} AND target_role = ${row.target_role}
          AND duration_hours = Unwrap(CAST(${row.duration_hours} AS Uint32)) AND reason = ${row.reason} AND status = ${row.status}
          AND IF(${row.issued_by===null}, issued_by IS NULL, COALESCE(issued_by = CAST(${row.issued_by??''} AS Utf8?), false))
          AND created_at = Unwrap(CAST(${created} AS Timestamp)) AND expires_at = Unwrap(CAST(${expires} AS Timestamp))
          AND IF(${row.lifted_by===null}, lifted_by IS NULL, COALESCE(lifted_by = CAST(${row.lifted_by??''} AS Utf8?), false))
          AND IF(${lifted===null}, lifted_at IS NULL, COALESCE(lifted_at = CAST(${lifted??'1970-01-01T00:00:00.000000Z'} AS Timestamp?), false))
          AND IF(${row.lift_reason===null}, lift_reason IS NULL, COALESCE(lift_reason = CAST(${row.lift_reason??''} AS Utf8?), false)) AS exact_row
          FROM fam_account_suspensions WHERE target_id = ${row.target_id} AND suspension_id = ${row.suspension_id} LIMIT 2;`);
        if(existing.length){if(same.length!==1||same[0].exact_row!==true)abort('SUSPENSION_TARGET_CONFLICT');unchanged++;}
        else{
          await tx`INSERT INTO fam_account_suspensions
            (school_id,target_id,suspension_id,target_role,duration_hours,reason,status,issued_by,created_at,expires_at,lifted_by,lifted_at,lift_reason)
            VALUES (${row.school_id},${row.target_id},${row.suspension_id},${row.target_role},Unwrap(CAST(${row.duration_hours} AS Uint32)),
              ${row.reason},${row.status},IF(${row.issued_by===null},CAST(NULL AS Utf8?),CAST(${row.issued_by??''} AS Utf8?)),
              Unwrap(CAST(${created} AS Timestamp)),Unwrap(CAST(${expires} AS Timestamp)),
              IF(${row.lifted_by===null},CAST(NULL AS Utf8?),CAST(${row.lifted_by??''} AS Utf8?)),
              IF(${lifted===null},CAST(NULL AS Timestamp?),CAST(${lifted??'1970-01-01T00:00:00.000000Z'} AS Timestamp?)),
              IF(${row.lift_reason===null},CAST(NULL AS Utf8?),CAST(${row.lift_reason??''} AS Utf8?)));`;
          const confirmed=rows(await tx`SELECT suspension_id FROM fam_account_suspensions WHERE target_id = ${row.target_id}
            AND suspension_id = ${row.suspension_id} LIMIT 2;`);
          if(confirmed.length!==1)throw Error('suspension row postcondition failed');inserted++;
        }
      }
      // Rebuild one open lock only after all historical rows for its target are
      // reconciled; a lifted row must never become the lock for a newer active row.
      for(const targetId of targetIds){
        const desiredOpen=plan.openByTarget.get(targetId);
        const currentOpen=rows(await tx`SELECT school_id,suspension_id FROM fam_account_suspension_open WHERE target_id = ${targetId} LIMIT 2;`);
        if(currentOpen.length>1)abort('SUSPENSION_OPEN_TARGET_DUPLICATE');
        if(desiredOpen){
          if(currentOpen.length){
            if(currentOpen[0].school_id!==desiredOpen.school_id||currentOpen[0].suspension_id!==desiredOpen.suspension_id)
              abort('SUSPENSION_OPEN_TARGET_CONFLICT');
            const created=toYdbTimestamp(desiredOpen.created_at);
            const exactOpen=rows(await tx`SELECT created_at = Unwrap(CAST(${created} AS Timestamp)) AS exact_created
              FROM fam_account_suspension_open WHERE target_id = ${targetId} AND suspension_id = ${desiredOpen.suspension_id} LIMIT 2;`);
            if(exactOpen.length!==1||exactOpen[0].exact_created!==true)abort('SUSPENSION_OPEN_TARGET_CONFLICT');
            openUnchanged++;
          }else{
            const created=toYdbTimestamp(desiredOpen.created_at);
            await tx`INSERT INTO fam_account_suspension_open (target_id,school_id,suspension_id,created_at)
              VALUES (${targetId},${desiredOpen.school_id},${desiredOpen.suspension_id},Unwrap(CAST(${created} AS Timestamp)));`;
            openInserted++;
          }
        }else if(currentOpen.length)abort('SUSPENSION_OPEN_STATE_CONFLICT');
      }
      for(const event of plan.auditEvents){
        const target=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${event.target_id} LIMIT 2;`);
        const actor=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${event.actor_id} LIMIT 2;`);
        if(target.length!==1||target[0].school_id!==event.school_id||actor.length!==1||actor[0].school_id!==event.school_id)
          abort('SUSPENSION_AUDIT_PROFILE_LINK_MISSING_OR_CONFLICT');
        const suspension=rows(await tx`SELECT school_id,target_id,issued_by,lifted_by FROM fam_account_suspensions
          WHERE target_id = ${event.target_id} AND suspension_id = ${event.suspension_id} LIMIT 2;`);
        const sourceActor=event.action==='issued'?suspension[0]?.issued_by:suspension[0]?.lifted_by;
        if(suspension.length!==1||suspension[0].school_id!==event.school_id||suspension[0].target_id!==event.target_id||sourceActor!==event.actor_id)
          abort('SUSPENSION_AUDIT_SOURCE_LINK_MISSING_OR_CONFLICT');
        // Deterministic source/action event ids make replay a bounded primary-key lookup.
        const existing=rows(await tx`SELECT event_id FROM fam_account_suspension_audit WHERE event_id = ${event.event_id} LIMIT 2;`);
        if(existing.length>1)abort('SUSPENSION_AUDIT_EVENT_DUPLICATE');
        const created=toYdbTimestamp(event.created_at),expires=toYdbTimestamp(event.expires_at);
        if(existing.length){
          const same=await verifyAuditEvent(tx,event,created,expires);
          if(same.length!==1||Object.values(same[0]).some(value=>value!==true))abort('SUSPENSION_AUDIT_EVENT_CONFLICT');
          auditUnchanged++;
        }else{
          await tx`INSERT INTO fam_account_suspension_audit
            (event_id,school_id,target_id,actor_id,suspension_id,action,duration_hours,reason,expires_at,created_at)
            VALUES (${event.event_id},${event.school_id},${event.target_id},${event.actor_id},${event.suspension_id},${event.action},
              CAST(${event.duration_hours} AS Uint32?),CAST(${event.reason} AS Utf8?),CAST(${expires} AS Timestamp?),Unwrap(CAST(${created} AS Timestamp)));`;
          const confirmed=await verifyAuditEvent(tx,event,created,expires);
          if(confirmed.length!==1||Object.values(confirmed[0]).some(value=>value!==true))throw Error('suspension audit postcondition failed');auditInserted++;
        }
      }
      const sourceById=new Map(plan.rows.map(row=>[row.suspension_id,row])),reviewerChecks=new Set();
      for(const review of plan.auditReview){
        const source=sourceById.get(review.source_id);
        const reviewerKey=`${review.reviewed_by}\0${source?.school_id??''}`;
        if(reviewerChecks.has(reviewerKey))continue;
        const reviewer=rows(await tx`SELECT school_id,role,active,CAST(${toYdbTimestamp(review.reviewed_at)} AS Timestamp) <= CurrentUtcTimestamp() AS review_time_valid
          FROM fam_user_profiles WHERE user_id = ${review.reviewed_by} LIMIT 2;`);
        if(!source||reviewer.length!==1||reviewer[0].school_id!==source.school_id||reviewer[0].role!=='school_admin'
            ||reviewer[0].active!==true||reviewer[0].review_time_valid!==true)
          abort('SUSPENSION_AUDIT_REVIEWER_NOT_AUTHORIZED');
        reviewerChecks.add(reviewerKey);
      }
      return {ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted,unchanged,open_inserted:openInserted,
        open_unchanged:openUnchanged,audit_inserted:auditInserted,audit_unchanged:auditUnchanged,
        audit_reviewed:plan.auditReview.length,audit_excluded:plan.auditExcluded.length,
        audit_complete:plan.auditExcluded.length===0,live_import_authorized:false};
    });}catch(error){try{onError(error);}catch{}return fail(importCode(error)??'SUSPENSION_IMPORT_ROLLED_BACK');}
  }
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(plan.rows.length<=500)return importChunk(mapped);
    // Keep every target's full history and open restriction in one transaction.
    // Validate all groups before the first write.
    const groups=new Map();
    for(const row of plan.rows){
      const group=groups.get(row.target_id)??[];
      group.push(row);groups.set(row.target_id,group);
    }
    if([...groups.values()].some(group=>group.length>500))return fail('SUSPENSION_TARGET_HISTORY_TOO_LARGE');
    const batches=[];let batch=[];
    for(const group of groups.values()){
      if(batch.length+group.length>500){batches.push(batch);batch=[];}
      batch.push(...group);
    }
    if(batch.length)batches.push(batch);
    const totals={inserted:0,unchanged:0,open_inserted:0,open_unchanged:0,audit_inserted:0,audit_unchanged:0,
      audit_reviewed:0,audit_excluded:0};
    let completed=0;
    for(const batch of batches){
      const ids=new Set(batch.map(row=>row.suspension_id)),targets=new Set(batch.map(row=>row.target_id));
      const part={...mapped,rows:batch,open:mapped.open.filter(row=>targets.has(row.target_id)),
        audit_events:mapped.audit_events.filter(row=>ids.has(row.suspension_id)),
        audit_review:mapped.audit_review.filter(row=>ids.has(row.source_id)),
        audit_excluded:mapped.audit_excluded.filter(row=>ids.has(row.source_id))};
      const result=await importChunk(part);
      if(!result.ok)return {...result,completed_source_rows:completed,...totals};
      for(const key of Object.keys(totals))totals[key]+=result[key];
      completed+=batch.length;
    }
    return {ok:true,code:'SUSPENSION_BATCH_IMPORTED',...totals,
      audit_complete:totals.audit_excluded===0,live_import_authorized:false};
  }});
}
