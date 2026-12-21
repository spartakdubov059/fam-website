import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const fields=['event_id','school_id','actor_id','target_id','action','previous_role','created_at'];
const allowed=new Set(['role_granted','application_rejected','role_revoked']);
function prepare(mapped){
  if(!exact(mapped,['ok','code','rows','live_import_authorized'])||mapped.ok!==true||mapped.code!=='SCHOOL_ADMIN_AUDIT_MAPPING_READY'
    ||mapped.live_import_authorized!==false||!Array.isArray(mapped.rows)||mapped.rows.length>10000)return fail('INVALID_SCHOOL_ADMIN_AUDIT_IMPORT_PLAN');
  const ids=new Set(),rows=[];
  for(const row of mapped.rows){
    if(!exact(row,fields)||!UUID.test(row.event_id)||!UUID.test(row.actor_id)||!UUID.test(row.target_id)
      ||typeof row.school_id!=='string'||!row.school_id.trim()||!allowed.has(row.action)
      ||!['student','council_member','school_admin'].includes(row.previous_role)||typeof row.created_at!=='string')return fail('INVALID_SCHOOL_ADMIN_AUDIT_IMPORT_ROW');
    if((row.action==='role_revoked'&&!['council_member','school_admin'].includes(row.previous_role))
      ||(row.action!=='role_revoked'&&row.previous_role!=='student'))return fail('INVALID_SCHOOL_ADMIN_AUDIT_IMPORT_ROLE');
    try{toYdbTimestamp(row.created_at);}catch{return fail('INVALID_SCHOOL_ADMIN_AUDIT_IMPORT_ROW');}
    if(ids.has(row.event_id))return fail('DUPLICATE_SCHOOL_ADMIN_AUDIT_IMPORT_ID');ids.add(row.event_id);rows.push(Object.freeze({...row}));
  }
  rows.sort((a,b)=>a.event_id.localeCompare(b.event_id));
  return {ok:true,rows};
}
const importCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};

// Only writes minimized audit rows to disposable/approved target environments.
// It has no source client and cannot grant or revoke a role.
export function createSchoolAdminAuditYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid school admin audit query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;if(!plan.rows.length)return fail('EMPTY_SCHOOL_ADMIN_AUDIT_IMPORT');
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      for(const row of plan.rows){
        for(const actor of [row.actor_id,row.target_id]){
          const linked=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${actor} LIMIT 2;`);
          if(linked.length!==1||linked[0].school_id!==row.school_id)abort('SCHOOL_ADMIN_AUDIT_TARGET_PROFILE_MISSING_OR_CONFLICT');
        }
        const existing=rows(await tx`SELECT event_id FROM fam_school_admin_audit WHERE event_id = ${row.event_id} LIMIT 2;`);
        if(existing.length>1)abort('SCHOOL_ADMIN_AUDIT_TARGET_DUPLICATE');
        const at=toYdbTimestamp(row.created_at);
        if(existing.length){
          const exactRow=rows(await tx`SELECT school_id = ${row.school_id} AS exact_school,actor_id = ${row.actor_id} AS exact_actor,
            target_id = ${row.target_id} AS exact_target,action = ${row.action} AS exact_action,
            previous_role = ${row.previous_role} AS exact_role,created_at = CAST(${at} AS Timestamp) AS exact_created
            FROM fam_school_admin_audit WHERE event_id = ${row.event_id} LIMIT 2;`);
          if(exactRow.length!==1||Object.values(exactRow[0]).some(value=>value!==true))abort('SCHOOL_ADMIN_AUDIT_TARGET_CONFLICT');
          unchanged++;continue;
        }
        await tx`INSERT INTO fam_school_admin_audit (event_id,school_id,actor_id,target_id,action,previous_role,created_at)
          VALUES (${row.event_id},${row.school_id},${row.actor_id},${row.target_id},${row.action},${row.previous_role},Unwrap(CAST(${at} AS Timestamp)));`;
        const confirmed=rows(await tx`SELECT event_id FROM fam_school_admin_audit WHERE event_id = ${row.event_id} LIMIT 2;`);
        if(confirmed.length!==1)throw Error('school admin audit postcondition failed');inserted++;
      }
      return {ok:true,code:'SCHOOL_ADMIN_AUDIT_BATCH_IMPORTED',inserted,unchanged,live_import_authorized:false};
    });}catch(error){return fail(importCode(error)??'SCHOOL_ADMIN_AUDIT_IMPORT_ROLLED_BACK');}
  }});
}

export { prepare as validateSchoolAdminAuditImportPlan };
