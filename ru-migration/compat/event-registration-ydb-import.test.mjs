import test from 'node:test';
import assert from 'node:assert/strict';
import {mapLegacyEventRegistrations} from './event-registration-migration.mjs';
import {deriveLegacyEventOccupancy} from './event-occupancy-migration.mjs';
import {createEventRegistrationYdbImporter,toYdbEventRegistrationTimestamp} from './event-registration-ydb-import.mjs';

const event='edededed-eded-4ded-8ded-edededed0101';
const owner='edededed-eded-4ded-8ded-edededed0102';
const first='edededed-eded-4ded-8ded-edededed0103';
const second='edededed-eded-4ded-8ded-edededed0104';
const school='synthetic-event-school';
const firstSource='edededed-eded-4ded-8ded-edededed0105';
const secondSource='edededed-eded-4ded-8ded-edededed0106';
const timestamp='2026-12-02T10:00:00.123456Z';

function mapped(rows=[{id:firstSource,event_id:event,user_id:first,status:'pending',created_at:null}],eventType='request',taken=1){
  const registrations=mapLegacyEventRegistrations(rows,{events:[{event_id:event,owner_id:owner,school_id:school,event_type:eventType}],
    profiles:[owner,first,second].map(user_id=>({user_id,school_id:school}))});
  const occupancy=deriveLegacyEventOccupancy({events:[{event_id:event,event_type:eventType,max_seats:eventType==='limited'?3:0}],
    registrations:registrations.rows??[],sourceRows:[{event_id:event,taken}]});
  return {registrations,occupancy};
}

function fixture({eventType='request',maxSeats=0,failInsertAt=0}={}){
  const profiles=new Map([owner,first,second].map(user_id=>[user_id,{school_id:school}]));
  const events=new Map([[event,{user_id:owner,school_id:school,is_event:true,status:'active',event_type:eventType,max_seats:maxSeats}]]);
  const registrations=new Map(),occupancies=new Map();let begins=0,insertCalls=0;
  const pairKey=(eventId,userId)=>JSON.stringify([eventId,userId]);
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    begins++;
    const snapshot={registrations:new Map([...registrations].map(([key,row])=>[key,{...row}])),occupancies:new Map(occupancies)};
    const tx=(strings,...values)=>{
      const statement=strings.join('?');
      if(statement.includes('FROM fam_listings')){
        const [id]=values;return Promise.resolve([[...(events.has(id)?[{...events.get(id)}]:[])] ]);
      }
      if(statement.includes('FROM fam_user_profiles')){
        const [id]=values;return Promise.resolve([[...(profiles.has(id)?[{user_id:id,...profiles.get(id)}]:[])] ]);
      }
      if(statement.includes('WHERE legacy_source_id =')){
        const [sourceId]=values;return Promise.resolve([[...registrations.values()]
          .filter(row=>row.legacy_source_id===sourceId).map(({event_id,user_id})=>({event_id,user_id}))]);
      }
      if(statement.includes('SELECT legacy_source_id FROM fam_event_registrations')){
        const [eventId,userId]=values,row=registrations.get(pairKey(eventId,userId));
        return Promise.resolve([[...(row?[{legacy_source_id:row.legacy_source_id}]:[])] ]);
      }
      if(statement.includes('SELECT event_id,user_id,school_id,status,legacy_source_id,created_at')){
        const [eventId,userId]=values,key=pairKey(eventId,userId),row=registrations.get(key);
        return Promise.resolve([[...(row?[{...row}]:[])] ]);
      }
      if(statement.includes('SELECT school_id =')){
        const [targetSchool,status,sourceId,...rest]=values;
        const hasTimestamp=statement.includes('created_at = CAST');
        const eventId=values.at(-2),userId=values.at(-1),row=registrations.get(pairKey(eventId,userId));
        const createdAt=hasTimestamp?rest[0]:null;
        return Promise.resolve([[...(row?[{exact_school:row.school_id===targetSchool,exact_status:row.status===status,
          exact_source:row.legacy_source_id===sourceId,exact_created:hasTimestamp?row.created_at===createdAt:row.created_at===null}]:[])] ]);
      }
      if(statement.includes('COUNT(*) AS total')){
        const [eventId]=values,total=[...registrations.values()].filter(row=>row.event_id===eventId
          &&['pending','confirmed'].includes(row.status)).length;
        return Promise.resolve([[{total}]]);
      }
      if(statement.includes('SELECT taken FROM fam_event_occupancy')){
        const [eventId]=values;return Promise.resolve([[...(occupancies.has(eventId)?[{taken:occupancies.get(eventId)}]:[])] ]);
      }
      if(statement.includes('INSERT INTO fam_event_registrations')){
        insertCalls++;if(failInsertAt===insertCalls)throw new Error('injected registration transaction failure');
        const [event_id,user_id,school_id,status,...rest]=values;
        const hasTimestamp=statement.includes('CAST(? AS Timestamp?)');
        const created_at=hasTimestamp?rest[0]:null,legacy_source_id=hasTimestamp?rest[1]:rest[0];
        registrations.set(pairKey(event_id,user_id),{event_id,user_id,school_id,status,legacy_source_id,created_at});
        return Promise.resolve([[]]);
      }
      if(statement.includes('UPSERT INTO fam_event_occupancy')){
        const [eventId,taken]=values;occupancies.set(eventId,taken);return Promise.resolve([[]]);
      }
      throw new Error('unexpected event registration query: '+statement);
    };
    try{return await callback(tx);}catch(cause){
      registrations.clear();for(const [key,row] of snapshot.registrations)registrations.set(key,row);
      occupancies.clear();for(const [key,value] of snapshot.occupancies)occupancies.set(key,value);
      throw new Error('Transaction failed.',{cause});
    }
  };
  return {sql,profiles,events,registrations,occupancies,get begins(){return begins;}};
}

test('rejects invalid mappings, duplicates and divergent derived occupancy before YDB access',async()=>{
  const f=fixture(),importer=createEventRegistrationYdbImporter(f.sql),valid=mapped();
  assert.equal((await importer.importBatch({...valid.registrations,live_import_authorized:true},valid.occupancy)).code,
    'INVALID_EVENT_REGISTRATION_IMPORT_PLAN');
  assert.equal((await importer.importBatch(valid.registrations,{...valid.occupancy,rows:[{event_id:event,taken:2}]})).code,
    'EVENT_OCCUPANCY_IMPORT_PLAN_MISMATCH');
  assert.equal((await importer.importBatch({...valid.registrations,rows:[...valid.registrations.rows,...valid.registrations.rows]},valid.occupancy)).code,
    'DUPLICATE_EVENT_REGISTRATION_IMPORT_ROW');
  assert.equal(f.begins,0);
});

test('preserves timestamp precision and timezone offsets',()=>{
  assert.equal(toYdbEventRegistrationTimestamp(timestamp),timestamp);
  assert.equal(toYdbEventRegistrationTimestamp('2026-12-02T13:00:00.654321+03:00'),'2026-12-02T10:00:00.654321Z');
});

test('imports nullable registrations and occupancy atomically; exact retry does not increase seats',async()=>{
  const f=fixture(),importer=createEventRegistrationYdbImporter(f.sql),plan=mapped();
  assert.deepEqual(await importer.importBatch(plan.registrations,plan.occupancy),{
    ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted:1,unchanged:0,occupancy_rows_written:1,live_import_authorized:false});
  assert.equal(f.registrations.get(JSON.stringify([event,first])).created_at,null);
  assert.equal(f.occupancies.get(event),1);
  assert.deepEqual(await importer.importBatch(plan.registrations,plan.occupancy),{
    ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted:0,unchanged:1,occupancy_rows_written:1,live_import_authorized:false});
  assert.equal(f.occupancies.get(event),1);
});

test('imports cancelled registrations as history without reserving occupancy',async()=>{
  const f=fixture({eventType:'open'}),importer=createEventRegistrationYdbImporter(f.sql);
  const plan=mapped([{id:firstSource,event_id:event,user_id:first,status:'cancelled',created_at:timestamp}], 'open',0);
  assert.equal(plan.registrations.ok,true,JSON.stringify(plan.registrations));
  assert.equal(plan.occupancy.ok,true,JSON.stringify(plan.occupancy));
  assert.deepEqual(await importer.importBatch(plan.registrations,plan.occupancy),{
    ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted:1,unchanged:0,occupancy_rows_written:1,live_import_authorized:false});
  assert.equal(f.registrations.get(JSON.stringify([event,first])).status,'cancelled');
  assert.equal(f.occupancies.get(event),0);
  assert.deepEqual(await importer.importBatch(plan.registrations,plan.occupancy),{
    ok:true,code:'EVENT_REGISTRATION_BATCH_IMPORTED',inserted:0,unchanged:1,occupancy_rows_written:1,live_import_authorized:false});
  assert.equal(f.occupancies.get(event),0);
});

test('enforces target identity, event scope and limited capacity',async()=>{
  const f=fixture({eventType:'limited',maxSeats:1}),importer=createEventRegistrationYdbImporter(f.sql);
  const tooMany=mapped([
    {id:firstSource,event_id:event,user_id:first,status:'confirmed',created_at:timestamp},
    {id:secondSource,event_id:event,user_id:second,status:'confirmed',created_at:timestamp},
  ],'limited',2);
  assert.equal((await importer.importBatch(tooMany.registrations,tooMany.occupancy)).code,'EVENT_OCCUPANCY_SOURCE_MISMATCH');
  const missing=mapped([{id:firstSource,event_id:event,user_id:first,status:'confirmed',created_at:timestamp}], 'limited',1);
  f.profiles.delete(first);
  assert.equal((await importer.importBatch(missing.registrations,missing.occupancy)).code,'EVENT_REGISTRATION_TARGET_USER_MISSING_OR_AMBIGUOUS');
});

test('rolls back registrations and counters on a mid-batch failure',async()=>{
  const f=fixture({eventType:'limited',maxSeats:3,failInsertAt:2}),importer=createEventRegistrationYdbImporter(f.sql);
  const plan=mapped([
    {id:firstSource,event_id:event,user_id:first,status:'confirmed',created_at:timestamp},
    {id:secondSource,event_id:event,user_id:second,status:'confirmed',created_at:timestamp},
  ],'limited',2);
  assert.equal((await importer.importBatch(plan.registrations,plan.occupancy)).code,'EVENT_REGISTRATION_IMPORT_ROLLED_BACK');
  assert.equal(f.registrations.size,0);
  assert.equal(f.occupancies.size,0);
});
