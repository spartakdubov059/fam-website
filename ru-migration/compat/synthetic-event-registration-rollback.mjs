import {createHash} from 'node:crypto';
import {createEventRegistrationYdbImporter} from './event-registration-ydb-import.mjs';

// Disposable synthetic only. The journal and registration changes share one
// transaction. Existing registrations and occupancy are restored exactly.
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rows=result=>{if(!Array.isArray(result?.[0]))throw Error('invalid query result');return result[0];};
const proof=(runId,planDigest,snapshot)=>digest([runId,planDigest,snapshot]);
const valid=(runId,registration,occupancy,expectedDigest)=>{
  try{return typeof runId==='string'&&/^synthetic-event-rollback-[a-z0-9-]{8,80}$/.test(runId)
    &&typeof expectedDigest==='string'&&/^[a-f0-9]{64}$/.test(expectedDigest)
    &&Array.isArray(registration?.rows)&&registration.rows.length<=600
    &&registration.rows.every(row=>typeof row.school_id==='string'&&row.school_id.startsWith('synthetic-'))
    &&Array.isArray(occupancy?.rows)&&occupancy.rows.length<=500
    &&(registration.rows.length>0||occupancy.rows.length>0)
    &&digest([registration,occupancy])===expectedDigest;}catch{return false;}
};
function bound(tx,readOnly=false){
  const query=(strings,...values)=>{
    if(readOnly&&!/^\s*SELECT\b/i.test(strings[0]))throw Error('verification write forbidden');
    return tx(strings,...values);
  };
  query.begin=callback=>callback(query);
  return query;
}
async function occupancyState(tx,eventId){
  const found=rows(await tx`SELECT taken FROM fam_event_occupancy WHERE event_id=${eventId} LIMIT 2;`);
  if(found.length>1)throw Error('ambiguous occupancy');
  return found.length?Number(found[0].taken):null;
}
export const syntheticEventRollbackDigest=(registration,occupancy)=>digest([registration,occupancy]);

export async function importSyntheticEventRegistrations({sql,runId,registration,occupancy,expectedDigest}={}){
  try{registration=structuredClone(registration);occupancy=structuredClone(occupancy);}catch{return fail('INVALID_EVENT_ROLLBACK_SCOPE');}
  if(typeof sql?.begin!=='function'||!valid(runId,registration,occupancy,expectedDigest))return fail('INVALID_EVENT_ROLLBACK_SCOPE');
  try{return await sql.begin(async tx=>{
    const journal=rows(await tx`SELECT state FROM fam_synthetic_rollback_journal WHERE run_id=${runId};`);
    if(journal.length)return fail('EVENT_ROLLBACK_RUN_EXISTS');
    const ownership=[],counters=[];
    // Occupancy-only events must also belong to a disposable synthetic school.
    const eventIds=new Set([...registration.rows.map(r=>r.event_id),...occupancy.rows.map(r=>r.event_id)]);
    for(const eventId of eventIds){
      const event=rows(await tx`SELECT school_id,is_event FROM fam_listings WHERE id=${eventId} LIMIT 2;`);
      if(event.length!==1||event[0].is_event!==true||!event[0].school_id.startsWith('synthetic-'))
        throw Error('event_scope_mismatch');
    }
    for(const row of registration.rows){
      const found=rows(await tx`SELECT legacy_source_id FROM fam_event_registrations
        WHERE event_id=${row.event_id} AND user_id=${row.user_id} LIMIT 2;`);
      if(found.length>1)throw Error('ambiguous registration');
      ownership.push(found.length===0);
    }
    for(const row of occupancy.rows)counters.push({event_id:row.event_id,before:await occupancyState(tx,row.event_id)});
    const result=await createEventRegistrationYdbImporter(bound(tx)).importBatch(registration,occupancy);
    if(!result.ok||result.inserted!==ownership.filter(Boolean).length)throw Error('registration import failed');
    for(const item of counters){
      item.after=await occupancyState(tx,item.event_id);
      if(item.after!==occupancy.rows.find(row=>row.event_id===item.event_id).taken)throw Error('occupancy postcondition failed');
    }
    const snapshot={ownership,counters};
    await tx`INSERT INTO fam_synthetic_rollback_journal (run_id,plan_digest,ownership_json,ownership_digest,state)
      VALUES (${runId},${expectedDigest},${JSON.stringify(snapshot)},${proof(runId,expectedDigest,snapshot)},'imported');`;
    return {ok:true,code:'SYNTHETIC_EVENT_SCOPE_IMPORTED',live_cutover_authorized:false};
  });}catch{return fail('SYNTHETIC_EVENT_IMPORT_ROLLED_BACK');}
}

export async function rollbackSyntheticEventRegistrations({sql,runId,registration,occupancy,expectedDigest,beforeCommit=async()=>{},verifyOnly=false}={}){
  try{registration=structuredClone(registration);occupancy=structuredClone(occupancy);}catch{return fail('INVALID_EVENT_ROLLBACK_SCOPE');}
  if(typeof sql?.begin!=='function'||typeof beforeCommit!=='function'||typeof verifyOnly!=='boolean'||!valid(runId,registration,occupancy,expectedDigest))
    return fail('INVALID_EVENT_ROLLBACK_SCOPE');
  try{return await sql.begin(async tx=>{
    const journal=rows(await tx`SELECT plan_digest,ownership_json,ownership_digest,state
      FROM fam_synthetic_rollback_journal WHERE run_id=${runId};`);
    if(journal.length!==1||journal[0].plan_digest!==expectedDigest)return fail('EVENT_ROLLBACK_JOURNAL_MISMATCH');
    const snapshot=JSON.parse(journal[0].ownership_json);
    if(proof(runId,expectedDigest,snapshot)!==journal[0].ownership_digest
      ||!Array.isArray(snapshot.ownership)||snapshot.ownership.length!==registration.rows.length
      ||snapshot.ownership.some(flag=>typeof flag!=='boolean')||!Array.isArray(snapshot.counters)
      ||snapshot.counters.length!==occupancy.rows.length||snapshot.counters.some((item,i)=>
        item.event_id!==occupancy.rows[i].event_id||item.after!==occupancy.rows[i].taken
        ||!(item.before===null||Number.isSafeInteger(item.before)&&item.before>=0)))
      return fail('EVENT_ROLLBACK_JOURNAL_MISMATCH');
    if(journal[0].state==='rolled_back')return {ok:true,code:'SYNTHETIC_EVENT_SCOPE_ALREADY_ROLLED_BACK',live_cutover_authorized:false};
    if(journal[0].state!=='imported')return fail('EVENT_ROLLBACK_JOURNAL_MISMATCH');
    // The normal importer compares every stored field and the current active
    // count. A read-only wrapper prevents it from repairing missing records.
    const checked=await createEventRegistrationYdbImporter(bound(tx,true)).importBatch(registration,occupancy);
    if(!checked.ok||checked.inserted!==0||checked.unchanged!==registration.rows.length)return fail('EVENT_ROLLBACK_TARGET_CHANGED');
    for(const item of snapshot.counters)if(await occupancyState(tx,item.event_id)!==item.after)return fail('EVENT_ROLLBACK_TARGET_CHANGED');
    if(verifyOnly)return {ok:true,code:'SYNTHETIC_EVENT_SCOPE_VERIFIED',live_cutover_authorized:false};
    for(const [i,row] of registration.rows.entries())if(snapshot.ownership[i])
      await tx`DELETE FROM fam_event_registrations WHERE event_id=${row.event_id} AND user_id=${row.user_id};`;
    for(const item of snapshot.counters){
      if(item.before===null)await tx`DELETE FROM fam_event_occupancy WHERE event_id=${item.event_id};`;
      else if(item.before!==item.after)await tx`UPSERT INTO fam_event_occupancy (event_id,taken)
        VALUES (${item.event_id},Unwrap(CAST(${item.before} AS Uint32))); `;
    }
    await beforeCommit();
    await tx`UPDATE fam_synthetic_rollback_journal SET state='rolled_back' WHERE run_id=${runId};`;
    return {ok:true,code:'SYNTHETIC_EVENT_SCOPE_ROLLED_BACK',live_cutover_authorized:false};
  });}catch{return fail('SYNTHETIC_EVENT_ROLLBACK_ABORTED');}
}
