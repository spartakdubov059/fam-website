import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields=['id','school_id','target_id','issued_by','target_role','duration_hours','reason','status',
  'expires_at','lifted_at','lifted_by','lift_reason','created_at'];
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,keys)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===keys.length&&keys.every(key=>Object.hasOwn(row,key));
function normalizedTimestamp(value){
  if(typeof value!=='string'||value.length>35||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
      ||!Number.isFinite(Date.parse(value)))throw new TypeError('invalid timestamp');
  const result=toYdbTimestamp(value);
  const day=value.slice(0,10);
  if(new Date(`${day}T00:00:00.000Z`).toISOString().slice(0,10)!==day)throw new TypeError('invalid calendar date');
  return result;
}
const micros=value=>{
  const normalized=normalizedTimestamp(value),fraction=/\.(\d{6})Z$/.exec(normalized)?.[1]??'000000';
  return BigInt(Date.parse(normalized))*1000n+BigInt(fraction.slice(3));
};

// Maps source restriction state without changing profile activity or creating
// historical audit events that the source never stored.
export function mapLegacySuspensions(sourceRows,{profiles,snapshotAt}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length<1||sourceRows.length>500||!Array.isArray(profiles))return fail('INVALID_SUSPENSION_ROWS');
  let cutoff;try{cutoff=micros(snapshotAt);}catch{return fail('INVALID_SUSPENSION_SNAPSHOT_TIME');}
  const profileSchool=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)||typeof profile.school_id!=='string'
        ||!profile.school_id.trim()||profile.school_id.length>128||/[\u0000-\u001f\u007f]/.test(profile.school_id)
        ||profileSchool.has(profile.user_id))return fail('INVALID_SUSPENSION_PROFILES');
    profileSchool.set(profile.user_id,profile.school_id);
  }
  const ids=new Set(),activeTargets=new Set(),rows=[];
  for(const source of sourceRows){
    if(!exact(source,fields)||!UUID.test(source.id)||ids.has(source.id)||typeof source.school_id!=='string'
        ||!source.school_id.trim()||source.school_id.length>128||/[\u0000-\u001f\u007f]/.test(source.school_id)
        ||!UUID.test(source.target_id)||profileSchool.get(source.target_id)!==source.school_id
        ||(source.issued_by!==null&&!UUID.test(source.issued_by))
        ||(source.lifted_by!==null&&!UUID.test(source.lifted_by))
        ||!['student','council_member'].includes(source.target_role)||![24,72,168].includes(source.duration_hours)
        ||typeof source.reason!=='string'||source.reason.length>400||source.reason.trim().length<15
        ||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(source.reason)
        ||!['active','lifted','expired'].includes(source.status)
        ||(source.lift_reason!==null&&(typeof source.lift_reason!=='string'||source.lift_reason.length>240||source.lift_reason.includes('\u0000')))
        ||(source.status==='active'&&(source.lifted_at!==null||source.lifted_by!==null))
        ||(source.status!=='active'&&source.lifted_at===null))return fail('INVALID_SUSPENSION_ROW');
    try{
      normalizedTimestamp(source.created_at);normalizedTimestamp(source.expires_at);
      if(source.lifted_at!==null)normalizedTimestamp(source.lifted_at);
    }catch{return fail('INVALID_SUSPENSION_TIMESTAMP');}
    for(const actor of [source.issued_by,source.lifted_by])if(actor!==null&&profileSchool.get(actor)!==source.school_id)
      return fail('SUSPENSION_ACTOR_LINK_REQUIRED');
    const activeKey=`${source.school_id}\0${source.target_id}`;
    if(source.status==='active'){
      if(activeTargets.has(activeKey))return fail('DUPLICATE_ACTIVE_SUSPENSION');
      activeTargets.add(activeKey);
    }
    ids.add(source.id);
    rows.push(Object.freeze({school_id:source.school_id,target_id:source.target_id,suspension_id:source.id,
      target_role:source.target_role,duration_hours:source.duration_hours,reason:source.reason,status:source.status,
      issued_by:source.issued_by,created_at:source.created_at,expires_at:source.expires_at,
      lifted_by:source.lifted_by,lifted_at:source.lifted_at,lift_reason:source.lift_reason}));
  }
  rows.sort((a,b)=>a.target_id.localeCompare(b.target_id)||a.suspension_id.localeCompare(b.suspension_id));
  const open=rows.filter(row=>row.status==='active'&&micros(row.expires_at)>cutoff)
    .map(row=>Object.freeze({target_id:row.target_id,school_id:row.school_id,suspension_id:row.suspension_id,created_at:row.created_at}));
  return Object.freeze({ok:true,code:'SUSPENSION_MAPPING_READY',rows:Object.freeze(rows),open:Object.freeze(open),
    snapshot_at:snapshotAt,live_import_authorized:false});
}
