const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STATUSES=new Set(['pending','confirmed','rejected','cancelled']);
const EVENT_TYPES=new Set(['open','request','limited']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};
const targetEvent=row=>row&&row.is_event===true&&EVENT_TYPES.has(row.event_type)
  &&Number.isSafeInteger(Number(row.max_seats))&&Number(row.max_seats)>=0&&Number(row.max_seats)<=500
  ?{...row,max_seats:Number(row.max_seats)}:null;
function timestampParameter(value){
  if(typeof value!=='string')throw new TypeError('invalid registration timestamp');
  const match=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match||!Number.isFinite(Date.parse(value)))throw new TypeError('invalid registration timestamp');
  const day=new Date(`${match[1]}T00:00:00.000Z`),millis=Date.parse(value);
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==match[1]
      ||millis<0||millis>=Date.UTC(2106,0,1))throw new TypeError('registration timestamp outside YDB range');
  const fraction=(match[2]??'').padEnd(6,'0');
  return `${new Date(millis).toISOString().slice(0,23)}${fraction.slice(3).padStart(3,'0')}Z`;
}
function prepare(registrations,occupancy){
  if(!exact(registrations,['ok','code','rows','live_import_authorized'])||registrations.ok!==true
      ||registrations.code!=='EVENT_REGISTRATION_MAPPING_READY'||registrations.live_import_authorized!==false
      ||!Array.isArray(registrations.rows)||registrations.rows.length>10000
      ||!exact(occupancy,['ok','code','rows','live_import_authorized'])||occupancy.ok!==true
      ||occupancy.code!=='EVENT_OCCUPANCY_DERIVATION_READY'||occupancy.live_import_authorized!==false
      ||!Array.isArray(occupancy.rows)||occupancy.rows.length>10000)return fail('INVALID_EVENT_REGISTRATION_IMPORT_PLAN');
  const ids=new Set(),pairs=new Set(),registrationRows=[],sourceCounts=new Map(),derivedCounts=new Map();
  for(const row of registrations.rows){
    if(!exact(row,['event_id','user_id','school_id','status','legacy_source_id','created_at'])
        ||![row.event_id,row.user_id,row.legacy_source_id].every(value=>typeof value==='string'&&UUID.test(value))
        ||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>200||!STATUSES.has(row.status)
        ||(row.created_at!==null&&typeof row.created_at!=='string'))return fail('INVALID_EVENT_REGISTRATION_IMPORT_ROW');
    try{if(row.created_at!==null)timestampParameter(row.created_at);}catch{return fail('INVALID_EVENT_REGISTRATION_IMPORT_ROW');}
    const pair=JSON.stringify([row.event_id,row.user_id]);
    if(ids.has(row.legacy_source_id)||pairs.has(pair))return fail('DUPLICATE_EVENT_REGISTRATION_IMPORT_ROW');
    ids.add(row.legacy_source_id);pairs.add(pair);
    if(row.status==='pending'||row.status==='confirmed')derivedCounts.set(row.event_id,(derivedCounts.get(row.event_id)??0)+1);
    registrationRows.push(Object.freeze({...row}));
  }
  for(const row of occupancy.rows){
    if(!exact(row,['event_id','taken'])||typeof row.event_id!=='string'||!UUID.test(row.event_id)
        ||!Number.isSafeInteger(row.taken)||row.taken<0||row.taken>2_147_483_647||sourceCounts.has(row.event_id))
      return fail('INVALID_EVENT_OCCUPANCY_IMPORT_ROW');
    sourceCounts.set(row.event_id,row.taken);
  }
  const eventIds=new Set([...registrationRows.map(row=>row.event_id),...sourceCounts.keys()]);
  for(const eventId of eventIds){
    const expected=derivedCounts.get(eventId)??0;
    if((sourceCounts.get(eventId)??0)!==expected)return fail('EVENT_OCCUPANCY_IMPORT_PLAN_MISMATCH');
  }
  registrationRows.sort((a,b)=>a.event_id.localeCompare(b.event_id)||a.user_id.localeCompare(b.user_id));
  return {ok:true,registrations:registrationRows,sourceCounts,eventIds:[...eventIds].sort()};
}

// Validate the full source plan before splitting it into event-scoped transactions.
export function validateEventRegistrationImportPlan(registration,occupancy){
  const plan=prepare(registration,occupancy);
  if(!plan.ok)return plan;
  if(!plan.registrations.length&&!plan.sourceCounts.size)return fail('EMPTY_EVENT_REGISTRATION_IMPORT');
  return {ok:true,code:'EVENT_REGISTRATION_PLAN_VALID',live_cutover_authorized:false};
}

// Replays registration rows and their derived occupancy in one transaction.
// This does not read a source database or authorize an account/data cutover.
export function createEventRegistrationYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid registration query result');return result[0];};
  return Object.freeze({async importBatch(registrationPlan,occupancyPlan){
    const plan=prepare(registrationPlan,occupancyPlan);if(!plan.ok)return plan;
    if(!plan.registrations.length&&!plan.sourceCounts.size)return fail('EMPTY_EVENT_REGISTRATION_IMPORT');
    const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
    try{return await sql.begin(async tx=>{
      const eventState=new Map(),baseline=new Map(),newActiveCounts=new Map();let inserted=0,unchanged=0;
      for(const row of plan.registrations){
        let event=eventState.get(row.event_id);
        if(!event){
          const found=rows(await tx`SELECT user_id,school_id,is_event,status,event_type,max_seats
            FROM fam_listings WHERE id = ${row.event_id} LIMIT 2;`);
          if(found.length!==1||!targetEvent(found[0]))
            abort('EVENT_REGISTRATION_TARGET_EVENT_MISSING_OR_INVALID');
          event=targetEvent(found[0]);eventState.set(row.event_id,event);
        }
        if(event.school_id!==row.school_id||event.user_id===row.user_id
            ||(row.status!=='cancelled'&&((row.status==='pending'&&event.event_type!=='request')
            ||(row.status==='confirmed'&&event.event_type==='request'))))abort('EVENT_REGISTRATION_TARGET_SCOPE_MISMATCH');
        const users=rows(await tx`SELECT school_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
        if(users.length!==1||users[0].school_id!==event.school_id)abort('EVENT_REGISTRATION_TARGET_USER_MISSING_OR_AMBIGUOUS');
        const reusedSource=rows(await tx`SELECT event_id,user_id FROM fam_event_registrations
          WHERE legacy_source_id = ${row.legacy_source_id} LIMIT 2;`);
        if(reusedSource.length>1||(reusedSource.length===1
            &&(reusedSource[0].event_id!==row.event_id||reusedSource[0].user_id!==row.user_id)))
          abort('EVENT_REGISTRATION_SOURCE_ID_CONFLICT');
        const existing=rows(await tx`SELECT event_id,user_id,school_id,status,legacy_source_id,created_at
          FROM fam_event_registrations WHERE event_id = ${row.event_id} AND user_id = ${row.user_id} LIMIT 2;`);
        if(existing.length>1)abort('EVENT_REGISTRATION_TARGET_DUPLICATE');
        if(existing.length===1){
          const created= row.created_at===null
            ?rows(await tx`SELECT school_id = ${row.school_id} AS exact_school,status = ${row.status} AS exact_status,
              legacy_source_id = ${row.legacy_source_id} AS exact_source,created_at IS NULL AS exact_created
              FROM fam_event_registrations WHERE event_id = ${row.event_id} AND user_id = ${row.user_id} LIMIT 2;`)
            :rows(await tx`SELECT school_id = ${row.school_id} AS exact_school,status = ${row.status} AS exact_status,
              legacy_source_id = ${row.legacy_source_id} AS exact_source,
              created_at = CAST(${timestampParameter(row.created_at)} AS Timestamp?) AS exact_created
              FROM fam_event_registrations WHERE event_id = ${row.event_id} AND user_id = ${row.user_id} LIMIT 2;`);
          if(created.length!==1||created[0].exact_school!==true||created[0].exact_status!==true
              ||created[0].exact_source!==true||created[0].exact_created!==true)
            abort('EVENT_REGISTRATION_TARGET_CONFLICT');
          unchanged++;
        }else{
          if(reusedSource.length)abort('EVENT_REGISTRATION_SOURCE_ID_CONFLICT');
          if(row.status==='pending'||row.status==='confirmed')
            newActiveCounts.set(row.event_id,(newActiveCounts.get(row.event_id)??0)+1);
          inserted++;
        }
      }
      for(const eventId of plan.eventIds){
        let event=eventState.get(eventId);
        if(!event){
          const found=rows(await tx`SELECT user_id,school_id,is_event,status,event_type,max_seats
            FROM fam_listings WHERE id = ${eventId} LIMIT 2;`);
          if(found.length!==1||!targetEvent(found[0]))
            abort('EVENT_OCCUPANCY_TARGET_EVENT_MISSING_OR_INVALID');
          event=targetEvent(found[0]);eventState.set(eventId,event);
        }
        const countRows=rows(await tx`SELECT COUNT(*) AS total FROM fam_event_registrations
          WHERE event_id = ${eventId} AND status IN ('pending','confirmed');`);
        if(countRows.length!==1)abort('EVENT_OCCUPANCY_TARGET_COUNT_UNAVAILABLE');
        const count=Number(countRows[0].total);
        if(!Number.isSafeInteger(count)||count<0)abort('EVENT_OCCUPANCY_TARGET_COUNT_INVALID');
        const occupancyRows=rows(await tx`SELECT taken FROM fam_event_occupancy WHERE event_id = ${eventId} LIMIT 2;`);
        if(occupancyRows.length>1||Number(occupancyRows[0]?.taken??0)!==count
            ||(!plan.sourceCounts.has(eventId)&&occupancyRows.length!==0))abort('EVENT_OCCUPANCY_TARGET_INCONSISTENT');
        const finalCount=count+(newActiveCounts.get(eventId)??0);
        const sourceCount=plan.sourceCounts.get(eventId)??0;
        if(finalCount!==sourceCount||(event.event_type==='limited'&&finalCount>event.max_seats))
          abort('EVENT_OCCUPANCY_SOURCE_MISMATCH');
        baseline.set(eventId,{finalCount,previousCount:count,hasOccupancy:occupancyRows.length===1});
      }
      for(const row of plan.registrations){
        const existing=rows(await tx`SELECT legacy_source_id FROM fam_event_registrations
          WHERE event_id = ${row.event_id} AND user_id = ${row.user_id} LIMIT 1;`);
        if(existing.length)continue;
        if(row.created_at===null){
          await tx`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at,legacy_source_id)
            VALUES (${row.event_id},${row.user_id},${row.school_id},${row.status},CAST(NULL AS Timestamp?),${row.legacy_source_id});`;
        }else{
          const timestamp=timestampParameter(row.created_at);
          await tx`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at,legacy_source_id)
            VALUES (${row.event_id},${row.user_id},${row.school_id},${row.status},CAST(${timestamp} AS Timestamp?),${row.legacy_source_id});`;
        }
        const confirmed=rows(await tx`SELECT legacy_source_id FROM fam_event_registrations
          WHERE event_id = ${row.event_id} AND user_id = ${row.user_id} LIMIT 2;`);
        if(confirmed.length!==1||confirmed[0].legacy_source_id!==row.legacy_source_id)throw Error('registration import postcondition failed');
      }
      for(const [eventId,state] of baseline){
        // A resumed or incremental import can add registrations to an event
        // whose occupancy row already exists. Keep the counter in the same
        // transaction as the registrations in that case as well.
        if(plan.sourceCounts.has(eventId)&&(!state.hasOccupancy||state.previousCount!==state.finalCount)){
          await tx`UPSERT INTO fam_event_occupancy (event_id,taken)
            VALUES (${eventId},Unwrap(CAST(${state.finalCount} AS Uint32)));`;
          const confirmed=rows(await tx`SELECT taken FROM fam_event_occupancy WHERE event_id = ${eventId} LIMIT 2;`);
          if(confirmed.length!==1||Number(confirmed[0].taken)!==state.finalCount)throw Error('event occupancy postcondition failed');
        }
      }
      return {ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted,unchanged,
        occupancy_rows_written:plan.sourceCounts.size,live_import_authorized:false};
    });}catch(error){return fail(importCodeOf(error)??'EVENT_REGISTRATION_IMPORT_ROLLED_BACK');}
  }});
}

export {timestampParameter as toYdbEventRegistrationTimestamp};
