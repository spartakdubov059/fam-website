// Map source registrations only after events and profiles were reconciled.
// This module performs no source reads, database writes, or live authorization.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STATUSES=new Set(['pending','confirmed','rejected','cancelled']);
const EVENT_TYPES=new Set(['open','request','limited']);
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));

function validTimestamp(value){
  if(typeof value!=='string')return false;
  const match=TIMESTAMP.exec(value);
  if(!match)return false;
  const midnight=new Date(`${match[1]}T00:00:00.000Z`);
  const millis=Date.parse(value);
  return Number.isFinite(millis)&&Number.isFinite(midnight.getTime())&&midnight.toISOString().slice(0,10)===match[1];
}

export function mapLegacyEventRegistrations(sourceRows,{events,profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(events)||!Array.isArray(profiles))return fail('INVALID_EVENT_REGISTRATION_INPUT');
  const eventById=new Map();
  for(const event of events){
    if(!exact(event,['event_id','owner_id','school_id','event_type'])
      ||typeof event.event_id!=='string'||!UUID.test(event.event_id)
      ||typeof event.owner_id!=='string'||!UUID.test(event.owner_id)
      ||typeof event.school_id!=='string'||!event.school_id.trim()
      ||!EVENT_TYPES.has(event.event_type)||eventById.has(event.event_id))return fail('INVALID_MAPPED_EVENTS');
    eventById.set(event.event_id,event);
  }
  const schoolByUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||typeof profile.user_id!=='string'||!UUID.test(profile.user_id)
      ||typeof profile.school_id!=='string'||!profile.school_id.trim()||schoolByUser.has(profile.user_id))return fail('INVALID_MAPPED_PROFILES');
    schoolByUser.set(profile.user_id,profile.school_id);
  }
  const sourceIds=new Set(),pairs=new Set(),rows=[];
  for(let index=0;index<sourceRows.length;index++){
    const source=sourceRows[index];
    if(!exact(source,['id','event_id','user_id','status','created_at'])
      ||typeof source.id!=='string'||!UUID.test(source.id)
      ||typeof source.event_id!=='string'||!UUID.test(source.event_id)
      ||typeof source.user_id!=='string'||!UUID.test(source.user_id)
      ||!STATUSES.has(source.status)||(source.created_at!==null&&!validTimestamp(source.created_at)))return {...fail('INVALID_EVENT_REGISTRATION'),row_index:index};
    const event=eventById.get(source.event_id);
    if(!event)return {...fail('UNKNOWN_REGISTRATION_EVENT'),row_index:index};
    const userSchool=schoolByUser.get(source.user_id);
    if(!userSchool||userSchool!==event.school_id||source.user_id===event.owner_id)return {...fail('EVENT_REGISTRATION_SCOPE_MISMATCH'),row_index:index};
    if(source.status!=='cancelled'&&((source.status==='pending'&&event.event_type!=='request')
      ||(source.status==='confirmed'&&event.event_type==='request')))return {...fail('EVENT_REGISTRATION_STATUS_MISMATCH'),row_index:index};
    const pair=JSON.stringify([source.event_id,source.user_id]);
    if(sourceIds.has(source.id))return {...fail('DUPLICATE_EVENT_REGISTRATION_ID'),row_index:index};
    if(pairs.has(pair))return {...fail('DUPLICATE_EVENT_REGISTRATION'),row_index:index};
    sourceIds.add(source.id);pairs.add(pair);
    rows.push(Object.freeze({event_id:source.event_id,user_id:source.user_id,school_id:event.school_id,
      status:source.status,legacy_source_id:source.id,created_at:source.created_at}));
  }
  rows.sort((a,b)=>a.event_id.localeCompare(b.event_id)||a.user_id.localeCompare(b.user_id));
  return Object.freeze({ok:true,code:'EVENT_REGISTRATION_MAPPING_READY',rows:Object.freeze(rows),live_import_authorized:false});
}
