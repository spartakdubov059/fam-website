import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mapLegacyEventRegistrations} from './event-registration-migration.mjs';

const event='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const owner='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const user='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const sourceId='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const school='lyceum_3';
const fixture=()=>({
  events:[{event_id:event,owner_id:owner,school_id:school,event_type:'request'}],
  profiles:[{user_id:owner,school_id:school},{user_id:user,school_id:school}],
  rows:[{id:sourceId,event_id:event,user_id:user,status:'pending',created_at:'2026-11-20T10:00:00.123456Z'}],
});

test('registration mapping retains source UUID and microsecond timestamp and derives school from event',()=>{
  const x=fixture(),result=mapLegacyEventRegistrations(x.rows,{events:x.events,profiles:x.profiles});
  assert.deepEqual(result,{ok:true,code:'EVENT_REGISTRATION_MAPPING_READY',rows:[{
    event_id:event,user_id:user,school_id:school,status:'pending',legacy_source_id:sourceId,created_at:'2026-11-20T10:00:00.123456Z',
  }],live_import_authorized:false});
});

for(const [name,mutate,code] of [
  ['missing event',x=>{x.rows[0].event_id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';},'UNKNOWN_REGISTRATION_EVENT'],
  ['missing profile',x=>{x.profiles=x.profiles.filter(p=>p.user_id!==user);},'EVENT_REGISTRATION_SCOPE_MISMATCH'],
  ['cross-school profile',x=>{x.profiles.find(p=>p.user_id===user).school_id='lyceum_9';},'EVENT_REGISTRATION_SCOPE_MISMATCH'],
  ['event owner registration',x=>{x.rows[0].user_id=owner;},'EVENT_REGISTRATION_SCOPE_MISMATCH'],
  ['incompatible request status',x=>{x.rows[0].status='confirmed';},'EVENT_REGISTRATION_STATUS_MISMATCH'],
  ['unsupported source status',x=>{x.rows[0].status='expired';},'INVALID_EVENT_REGISTRATION'],
  ['duplicate event and user pair',x=>{x.rows.push({...x.rows[0],id:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'});},'DUPLICATE_EVENT_REGISTRATION'],
])test(`registration mapper rejects ${name}`,()=>{
  const x=fixture();mutate(x);
  assert.equal(mapLegacyEventRegistrations(x.rows,{events:x.events,profiles:x.profiles}).code,code);
});

test('registration mapper preserves cancelled history for request and open events',()=>{
  for(const eventType of ['request','open']){
    const x=fixture();x.events[0].event_type=eventType;x.rows[0].status='cancelled';
    const result=mapLegacyEventRegistrations(x.rows,{events:x.events,profiles:x.profiles});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(result.rows[0].status,'cancelled');
    assert.equal(result.rows[0].legacy_source_id,sourceId);
  }
});

test('registration mapper preserves nullable source timestamp without inventing a replacement',()=>{
  const x=fixture();x.rows[0].created_at=null;
  const result=mapLegacyEventRegistrations(x.rows,{events:x.events,profiles:x.profiles});
  assert.equal(result.ok,true);
  assert.equal(result.rows[0].created_at,null);
  assert.equal(result.live_import_authorized,false);
});

test('target schema keeps imported timestamp nullable while RU-native writes still set it',()=>{
  const schema=readFileSync(new URL('../app/backend/schema/06_event_registrations.yql',import.meta.url),'utf8');
  const repository=readFileSync(new URL('../app/backend/repositories/ydb-listings.mjs',import.meta.url),'utf8');
  assert.match(schema,/created_at Timestamp\?/);
  assert.match(repository,/VALUES \(\$\{eventId\}, \$\{userId\}, \$\{event\.school_id\}, \$\{status\}, CurrentUtcTimestamp\(\)\)/);
});

test('source cancellation migration allows cancelled history and releases occupied seats',()=>{
  const source=readFileSync(new URL('../../supabase/migrations/20261109134551_restore_safe_event_registration_cancellation.sql',import.meta.url),'utf8');
  assert.match(source,/CHECK \(status IN \('pending', 'confirmed', 'rejected', 'cancelled'\)\)/);
  assert.match(source,/v_old_reserved := old\.status IN \('pending', 'confirmed'\)/);
  assert.match(source,/v_new_reserved := new\.status IN \('pending', 'confirmed'\)/);
});

test('registration mapper rejects duplicate source IDs before pair normalization',()=>{
  const x=fixture(),other='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  x.profiles.push({user_id:other,school_id:school});
  x.rows.push({...x.rows[0],user_id:other});
  assert.equal(mapLegacyEventRegistrations(x.rows,{events:x.events,profiles:x.profiles}).code,'DUPLICATE_EVENT_REGISTRATION_ID');
});

test('YDB rehearsal routes registrations through the transactional importer and cleans its occupancy row',()=>{
  const integration=readFileSync(new URL('./integration-synthetic-event-registration-import.mjs',import.meta.url),'utf8');
  const exporter=readFileSync(new URL('./event-registration-source-export.mjs',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(integration.includes("import { exportLegacyEventRegistrations } from './event-registration-source-export.mjs'"));
  assert.ok(integration.includes('await exportLegacyEventRegistrations('));
  assert.ok(integration.includes('createEventRegistrationYdbImporter'));
  assert.ok(exporter.includes('deriveLegacyEventOccupancy'));
  assert.ok(integration.includes('exact retry and occupancy recovery'));
  assert.ok(workflow.includes('integration-synthetic-event-registration-import.mjs'));
});
