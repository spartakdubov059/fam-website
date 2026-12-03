import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveLegacyEventOccupancy } from './event-occupancy-migration.mjs';
import { mapLegacyEventRegistrations } from './event-registration-migration.mjs';

const eventA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const eventB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const eventC = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const owner = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const userA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const userB = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const userC = '99999999-9999-4999-8999-999999999999';
const school = 'lyceum_3';
const fixture = () => {
  const events = [
    { event_id: eventA, owner_id: owner, school_id: school, event_type: 'request', max_seats: 0 },
    { event_id: eventB, owner_id: owner, school_id: school, event_type: 'limited', max_seats: 2 },
    { event_id: eventC, owner_id: owner, school_id: school, event_type: 'open', max_seats: 0 },
  ];
  const profiles = [owner, userA, userB, userC].map(user_id => ({ user_id, school_id: school }));
  const source = [
    { id: '11111111-1111-4111-8111-111111111111', event_id: eventA, user_id: userA, status: 'pending', created_at: '2026-11-20T10:00:00Z' },
    { id: '22222222-2222-4222-8222-222222222222', event_id: eventB, user_id: userB, status: 'confirmed', created_at: '2026-11-20T10:01:00Z' },
    { id: '33333333-3333-4333-8333-333333333333', event_id: eventB, user_id: userA, status: 'rejected', created_at: '2026-11-20T10:02:00Z' },
    { id: '44444444-4444-4444-8444-444444444444', event_id: eventB, user_id: userC, status: 'confirmed', created_at: '2026-11-20T10:03:00Z' },
  ];
  const mapped = mapLegacyEventRegistrations(source, { events: events.map(({ event_id, owner_id, school_id, event_type }) => ({ event_id, owner_id, school_id, event_type })), profiles });
  assert.equal(mapped.ok, true);
  return { events: events.map(({ event_id, event_type, max_seats }) => ({ event_id, event_type, max_seats })),
    registrations: mapped.rows.map(row => ({ ...row })),
    sourceRows: [{ event_id: eventA, taken: 1 }, { event_id: eventB, taken: 2 }, { event_id: eventC, taken: 0 }] };
};

test('derives pending and confirmed seats, excludes rejected rows, and retains source zero counters', () => {
  const result = deriveLegacyEventOccupancy(fixture());
  assert.deepEqual(result, {
    ok: true, code: 'EVENT_OCCUPANCY_DERIVATION_READY',
    rows: [{ event_id: eventA, taken: 1 }, { event_id: eventB, taken: 2 }, { event_id: eventC, taken: 0 }],
    live_import_authorized: false,
  });
});

test('source rule and target counter type remain aligned with reviewed SQL and YQL', () => {
  const source = readFileSync(new URL('../../supabase/migrations/20261108002701_replace_event_occupancy_with_atomic_counter.sql', import.meta.url), 'utf8');
  const target = readFileSync(new URL('../app/backend/schema/06_event_registrations.yql', import.meta.url), 'utf8');
  assert.match(source, /where status in \('pending', 'confirmed'\)[\s\S]*?group by event_id/i);
  assert.match(target, /CREATE TABLE fam_event_occupancy \([\s\S]*?taken Uint32 NOT NULL[\s\S]*?PRIMARY KEY \(event_id\)/);
});

for (const [name, mutate, code] of [
  ['unexpected top-level field', x => { x.unreviewed = true; }, 'INVALID_EVENT_OCCUPANCY_INPUT'],
  ['mismatched source count', x => { x.sourceRows[0].taken = 2; }, 'EVENT_OCCUPANCY_MISMATCH'],
  ['missing positive source counter', x => { x.sourceRows = [x.sourceRows[1]]; }, 'EVENT_OCCUPANCY_MISMATCH'],
  ['unknown event in a registration', x => { x.registrations[0].event_id = '88888888-8888-4888-8888-888888888888'; }, 'UNKNOWN_REGISTRATION_EVENT'],
  ['unknown event in source occupancy', x => { x.sourceRows[0].event_id = '88888888-8888-4888-8888-888888888888'; }, 'UNKNOWN_SOURCE_OCCUPANCY_EVENT'],
  ['duplicate source occupancy event', x => { x.sourceRows.push({ ...x.sourceRows[0] }); }, 'DUPLICATE_SOURCE_EVENT_OCCUPANCY'],
  ['negative source count', x => { x.sourceRows[0].taken = -1; }, 'INVALID_SOURCE_EVENT_OCCUPANCY'],
  ['fractional source count', x => { x.sourceRows[0].taken = 1.5; }, 'INVALID_SOURCE_EVENT_OCCUPANCY'],
  ['source count outside the source integer range', x => { x.sourceRows[0].taken = 2_147_483_648; }, 'INVALID_SOURCE_EVENT_OCCUPANCY'],
  ['unknown registration status', x => { x.registrations[0].status = 'expired'; }, 'INVALID_MAPPED_EVENT_REGISTRATION'],
  ['invalid registration calendar date', x => { x.registrations[0].created_at = '2026-02-31T10:00:00Z'; }, 'INVALID_MAPPED_EVENT_REGISTRATION'],
  ['extra registration field', x => { x.registrations[0].extra = true; }, 'INVALID_MAPPED_EVENT_REGISTRATION'],
  ['non-limited event with a seat cap', x => { x.events.find(row => row.event_id === eventC).max_seats = 1; }, 'INVALID_EVENT_OCCUPANCY_EVENTS'],
  ['duplicate event id', x => { x.events.push({ ...x.events[0] }); }, 'INVALID_EVENT_OCCUPANCY_EVENTS'],
  ['over capacity', x => { x.events.find(row => row.event_id === eventB).max_seats = 1; }, 'EVENT_OCCUPANCY_CAPACITY_EXCEEDED'],
]) test(`occupancy derivation rejects ${name}`, () => {
  const input = fixture();
  mutate(input);
  assert.equal(deriveLegacyEventOccupancy(input).code, code);
});

test('zero occupancy without a source row remains absent', () => {
  const input = fixture();
  input.sourceRows = input.sourceRows.filter(row => row.event_id !== eventC);
  assert.deepEqual(deriveLegacyEventOccupancy(input).rows, [{ event_id: eventA, taken: 1 }, { event_id: eventB, taken: 2 }]);
});

test('cancelled registration history is retained but excluded from occupancy',()=>{
  const input=fixture();
  input.registrations[0].status='cancelled';
  input.sourceRows[0].taken=0;
  const result=deriveLegacyEventOccupancy(input);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.deepEqual(result.rows,[{event_id:eventA,taken:0},{event_id:eventB,taken:2},{event_id:eventC,taken:0}]);
  assert.equal(input.registrations[0].status,'cancelled');
});

test('rejects source occupancy rows for non-event listings', () => {
  const input = fixture();
  input.sourceRows[0].event_id = owner;
  assert.equal(deriveLegacyEventOccupancy(input).code, 'UNKNOWN_SOURCE_OCCUPANCY_EVENT');
});
