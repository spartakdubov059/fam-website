import { createHash } from 'node:crypto';
import { mapLegacyEventRegistrations } from './event-registration-migration.mjs';
import { deriveLegacyEventOccupancy } from './event-occupancy-migration.mjs';

const REGISTRATION_FIELDS=Object.freeze(['id','event_id','user_id','status','created_at']);
const EVENT_FIELDS=Object.freeze(['id','user_id','school_id','is_event','event_type','max_seats']);
const PROFILE_FIELDS=Object.freeze(['id','school_id']);
const OCCUPANCY_FIELDS=Object.freeze(['event_id','taken']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const digest=(label,value)=>createHash('sha256').update(JSON.stringify([label,value])).digest('hex');
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const REGISTRATIONS_SQL=`SELECT id,event_id,user_id,status,
  CASE WHEN created_at IS NULL THEN NULL ELSE to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS created_at
  FROM public.event_registrations WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id ASC LIMIT $2`;
const OCCUPANCY_SQL=`SELECT event_id,taken FROM public.event_occupancy
  WHERE ($1::uuid IS NULL OR event_id > $1::uuid) ORDER BY event_id ASC LIMIT $2`;
const EVENTS_SQL=`SELECT id,user_id,school_id,is_event,event_type,max_seats FROM public.listings WHERE id = ANY($1::uuid[]) ORDER BY id ASC`;
const PROFILES_SQL=`SELECT id,school_id FROM public.profiles WHERE id = ANY($1::uuid[]) ORDER BY id ASC`;
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});
const validSnapshot=value=>exact(value,['ok','registrations','events','profiles','occupancy','snapshotDigest'])
  &&value.ok===true&&[value.registrations,value.events,value.profiles,value.occupancy].every(Array.isArray)
  &&typeof value.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(value.snapshotDigest);
const snapshotContentDigest=value=>digest('fam-ru-event-registration-source-v1',[
  value.registrations,value.events,value.profiles,value.occupancy,
]);

async function readPages(query,{sql,fields,pageSize,maxRows,afterField,kind}){
  const rows=[];let after=null;
  for(;;){
    let result;
    try{result=await query(sql,[after,pageSize]);}catch{throw sourceError(`${kind}_SOURCE_READ_FAILED`);}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError(`${kind}_SOURCE_PAGE_INVALID`);
    if(rows.length+result.rows.length>maxRows)throw sourceError(`${kind}_SOURCE_TOO_LARGE`);
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,fields)||typeof row[afterField]!=='string'||(after!==null&&row[afterField]<=after)
          ||(rows.length&&row[afterField]<=rows.at(-1)[afterField]))throw sourceError(`${kind}_SOURCE_PAGINATION_INVALID`);
      rows.push(row);
    }
    after=rows.at(-1)[afterField];
    if(result.rows.length<pageSize)break;
  }
  return rows;
}

// Registration, occupancy, event and minimal profile reads share one consistent
// read-only transaction. No message bodies or unrelated profile fields are read.
export function createPostgresEventRegistrationSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_EVENT_REGISTRATION_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('EVENT_REGISTRATION_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const registrations=await readPages(client.query.bind(client),{sql:REGISTRATIONS_SQL,fields:REGISTRATION_FIELDS,
        pageSize,maxRows,afterField:'id',kind:'EVENT_REGISTRATION'});
      const occupancy=await readPages(client.query.bind(client),{sql:OCCUPANCY_SQL,fields:OCCUPANCY_FIELDS,
        pageSize,maxRows,afterField:'event_id',kind:'EVENT_OCCUPANCY'});
      const eventIds=[...new Set([...registrations.map(row=>row.event_id),...occupancy.map(row=>row.event_id)])];
      let events=[],profiles=[];
      if(eventIds.length){
        const eventResult=await client.query(EVENTS_SQL,[eventIds]);
        if(!Array.isArray(eventResult?.rows)||eventResult.rows.length>eventIds.length
            ||eventResult.rows.some(row=>!exact(row,EVENT_FIELDS)))throw sourceError('EVENT_REGISTRATION_EVENT_ROWS_INVALID');
        events=eventResult.rows;
        const profileIds=[...new Set([...registrations.map(row=>row.user_id),...events.map(row=>row.user_id)])];
        const profileResult=profileIds.length?await client.query(PROFILES_SQL,[profileIds]):{rows:[]};
        if(!Array.isArray(profileResult?.rows)||profileResult.rows.length>profileIds.length
            ||profileResult.rows.some(row=>!exact(row,PROFILE_FIELDS)))throw sourceError('EVENT_REGISTRATION_PROFILE_ROWS_INVALID');
        profiles=profileResult.rows;
      }
      await client.query('COMMIT');inTransaction=false;
      const snapshotValue=[registrations,events,profiles,occupancy];
      return Object.freeze({ok:true,registrations:Object.freeze(registrations),events:Object.freeze(events),
        profiles:Object.freeze(profiles),occupancy:Object.freeze(occupancy),
        snapshotDigest:digest('fam-ru-event-registration-source-v1',snapshotValue)});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'EVENT_REGISTRATION_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

export async function exportLegacyEventRegistrations({snapshotReader,pageSize=100,maxRows=10000}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_EVENT_REGISTRATION_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!first?.ok)return fail(first?.code??'EVENT_REGISTRATION_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows});
    if(!second?.ok)return fail(second?.code??'EVENT_REGISTRATION_SOURCE_READ_FAILED');
  }catch{return fail('EVENT_REGISTRATION_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_EVENT_REGISTRATION_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==snapshotContentDigest(first)||second.snapshotDigest!==snapshotContentDigest(second))
    return fail('EVENT_REGISTRATION_SOURCE_DIGEST_MISMATCH');
  if(first.snapshotDigest!==second.snapshotDigest
      ||['registrations','events','profiles','occupancy'].some(key=>first[key].length!==second[key].length))
    return fail('EVENT_REGISTRATION_SOURCE_CHANGED_DURING_EXPORT');
  if(second.events.some(event=>event.is_event!==true||typeof event.id!=='string'
      ||typeof event.user_id!=='string'||typeof event.school_id!=='string'))return fail('INVALID_SOURCE_REGISTRATION_EVENT');
  const events=second.events.map(event=>({event_id:event.id,owner_id:event.user_id,school_id:event.school_id,event_type:event.event_type}));
  const profiles=second.profiles.map(profile=>({user_id:profile.id,school_id:profile.school_id}));
  const mapping=mapLegacyEventRegistrations(second.registrations,{events,profiles});
  if(!mapping.ok)return Object.freeze({...mapping,live_import_authorized:false});
  const occupancyEvents=second.events.map(event=>({event_id:event.id,event_type:event.event_type,max_seats:event.max_seats}));
  const occupancy=deriveLegacyEventOccupancy({events:occupancyEvents,registrations:mapping.rows,sourceRows:second.occupancy});
  if(!occupancy.ok)return Object.freeze({...occupancy,live_import_authorized:false});
  return Object.freeze({ok:true,code:'EVENT_REGISTRATION_SOURCE_EXPORTED',source_tables:Object.freeze([
    'public.event_registrations','public.event_occupancy','public.listings','public.profiles']),
    row_count:mapping.rows.length,source_digest:second.snapshotDigest,mapping,occupancy,live_import_authorized:false});
}
