import {toYdbTimestamp} from './notification-read-ydb-import.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
const targetFields=['school_id','target_id','suspension_id','target_role','duration_hours','reason','status','issued_by',
  'created_at','expires_at','lifted_by','lifted_at','lift_reason'];
const importCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};
const timestampMicros=value=>{const normalized=toYdbTimestamp(value),fraction=/\.(\d{6})Z$/.exec(normalized)?.[1]??'000000';return BigInt(Date.parse(normalized))*1000n+BigInt(fraction.slice(3));};
function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','open','snapshot_at','live_import_authorized'])||mapped.ok!==true
      ||mapped.code!=='SUSPENSION_MAPPING_READY'||mapped.live_import_authorized!==false||!Array.isArray(mapped.rows)
      ||mapped.rows.length<1||mapped.rows.length>500||!Array.isArray(mapped.open)||mapped.open.length>mapped.rows.length)
    return fail('INVALID_SUSPENSION_IMPORT_PLAN');
  let snapshot;try{snapshot=toYdbTimestamp(mapped.snapshot_at);}catch{return fail('INVALID_SUSPENSION_IMPORT_PLAN');}
  const byId=new Map(),sourceIds=new Set(),active=new Map(),expectedOpen=new Map();
  const capturedRows=[];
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
      const current=active.get(row.target_id);if(current)return fail('DUPLICATE_ACTIVE_SUSPENSION');
      active.set(row.target_id,row);
      if(timestampMicros(row.expires_at)>timestampMicros(mapped.snapshot_at))expectedOpen.set(row.target_id,row);
    }
  }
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
  return {ok:true,rows:Object.freeze(capturedRows),openByTarget,snapshot};
}

// Imports only prepared source records. Profile activity, roles and audit history
// are untouched; live_source access is deliberately absent.
export function createSuspensionYdbImporter(sql,{onError=()=>{}}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  if(typeof onError!=='function')throw new TypeError('suspension import error observer must be a function');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid suspension query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0,openInserted=0,openUnchanged=0;
      const targetIds=new Set();
      for(const row of plan.rows){
        targetIds.add(row.target_id);
        const target=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${row.target_id} LIMIT 2;`);
        if(target.length!==1||target[0].school_id!==row.school_id)abort('SUSPENSION_TARGET_PROFILE_MISSING_OR_CONFLICT');
        for(const actor of [row.issued_by,row.lifted_by])if(actor!==null){
          const linked=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${actor} LIMIT 2;`);
          if(linked.length!==1||linked[0].school_id!==row.school_id)abort('SUSPENSION_ACTOR_PROFILE_MISSING_OR_CONFLICT');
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
      return {ok:true,code:'SUSPENSION_BATCH_IMPORTED',inserted,unchanged,open_inserted:openInserted,
        open_unchanged:openUnchanged,live_import_authorized:false};
    });}catch(error){try{onError(error);}catch{}return fail(importCode(error)??'SUSPENSION_IMPORT_ROLLED_BACK');}
  }});
}
