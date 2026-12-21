import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { mapLegacyEventRegistrations } from './event-registration-migration.mjs';
import { deriveLegacyEventOccupancy } from './event-occupancy-migration.mjs';

// Hard-coded loopback YDB and UUID-shaped fixtures only. No external input.
const eventPending = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const eventOpen = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const eventZero = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const owner = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const userA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const userB = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const school = 'synthetic-occupancy-school';
const driver = new Driver('grpc://127.0.0.1:2136/local');
let sql;
let connected = false;

function buildMapping() {
  const mappedRegistrations = mapLegacyEventRegistrations([
    { id: '11111111-1111-4111-8111-111111111111', event_id: eventPending, user_id: userA, status: 'pending', created_at: '2026-11-24T12:00:00.123456Z' },
    { id: '22222222-2222-4222-8222-222222222222', event_id: eventOpen, user_id: userB, status: 'confirmed', created_at: '2026-11-24T12:00:01.123456Z' },
    { id: '33333333-3333-4333-8333-333333333333', event_id: eventOpen, user_id: userA, status: 'rejected', created_at: '2026-11-24T12:00:02.123456Z' },
  ], {
    events: [
      { event_id: eventPending, owner_id: owner, school_id: school, event_type: 'request' },
      { event_id: eventOpen, owner_id: owner, school_id: school, event_type: 'open' },
      { event_id: eventZero, owner_id: owner, school_id: school, event_type: 'open' },
    ],
    profiles: [owner, userA, userB].map(user_id => ({ user_id, school_id: school })),
  });
  assert.equal(mappedRegistrations.ok, true, JSON.stringify(mappedRegistrations));
  const occupancy = deriveLegacyEventOccupancy({
    events: [
      { event_id: eventPending, event_type: 'request', max_seats: 0 },
      { event_id: eventOpen, event_type: 'limited', max_seats: 1 },
      { event_id: eventZero, event_type: 'open', max_seats: 0 },
    ],
    registrations: mappedRegistrations.rows,
    sourceRows: [
      { event_id: eventPending, taken: 1 },
      { event_id: eventOpen, taken: 1 },
      { event_id: eventZero, taken: 0 },
    ],
  });
  assert.equal(occupancy.ok, true, JSON.stringify(occupancy));
  return { registrations: mappedRegistrations.rows, occupancy: occupancy.rows };
}

try {
  await driver.ready();
  const client = query(driver);
  sql = (strings, ...values) => {
    const statement = client(strings, ...values);
    statement.on('error', () => {});
    return statement;
  };
  sql.begin = client.begin.bind(client);
  connected = true;

  await sql.begin(async tx => {
    for (const eventId of [eventPending, eventOpen, eventZero]) {
      await tx`DELETE FROM fam_event_registrations WHERE event_id = ${eventId};`;
      await tx`DELETE FROM fam_event_occupancy WHERE event_id = ${eventId};`;
    }
  });

  const valid = buildMapping();
  const mismatched = deriveLegacyEventOccupancy({
    events: [
      { event_id: eventPending, event_type: 'request', max_seats: 0 },
      { event_id: eventOpen, event_type: 'limited', max_seats: 1 },
      { event_id: eventZero, event_type: 'open', max_seats: 0 },
    ],
    registrations: valid.registrations,
    sourceRows: [
      { event_id: eventPending, taken: 0 },
      { event_id: eventOpen, taken: 1 },
      { event_id: eventZero, taken: 0 },
    ],
  });
  assert.equal(mismatched.code, 'EVENT_OCCUPANCY_MISMATCH');
  const beforeImport = (await sql`SELECT event_id, taken FROM fam_event_occupancy
    WHERE event_id = ${eventPending} OR event_id = ${eventOpen} OR event_id = ${eventZero};`)[0];
  assert.equal(beforeImport.length, 0, 'a mismatched source counter must not create target rows');

  await sql.begin(async tx => {
    for (const row of valid.registrations) {
      await tx`INSERT INTO fam_event_registrations (event_id, user_id, school_id, status, created_at)
        VALUES (${row.event_id}, ${row.user_id}, ${row.school_id}, ${row.status},
          CAST(${row.created_at} AS Timestamp?));`;
    }
    for (const row of valid.occupancy) {
      await tx`INSERT INTO fam_event_occupancy (event_id, taken)
        VALUES (${row.event_id}, Unwrap(CAST(${row.taken} AS Uint32)));`;
    }
  });

  const storedRegistrations = (await sql`SELECT event_id, user_id, school_id, status, created_at
    FROM fam_event_registrations WHERE event_id = ${eventPending} OR event_id = ${eventOpen};`)[0];
  const storedOccupancy = (await sql`SELECT event_id, taken FROM fam_event_occupancy
    WHERE event_id = ${eventPending} OR event_id = ${eventOpen} OR event_id = ${eventZero};`)[0];
  const actualRegistrations = storedRegistrations.map(row => [row.event_id, row.user_id, row.school_id, row.status,
    new Date(row.created_at).toISOString()]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const expectedRegistrations = [
    [eventOpen, userA, school, 'rejected', '2026-11-24T12:00:02.123Z'],
    [eventOpen, userB, school, 'confirmed', '2026-11-24T12:00:01.123Z'],
    [eventPending, userA, school, 'pending', '2026-11-24T12:00:00.123Z'],
  ].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  assert.deepEqual(actualRegistrations, expectedRegistrations);
  assert.deepEqual(storedOccupancy.map(row => [row.event_id, Number(row.taken)]).sort((a, b) => a[0].localeCompare(b[0])),
    valid.occupancy.map(row => [row.event_id, row.taken]).sort((a, b) => a[0].localeCompare(b[0])));

  await assert.rejects(() => sql.begin(async tx => {
    await tx`UPSERT INTO fam_event_occupancy (event_id, taken)
      VALUES (${eventPending}, Unwrap(CAST(99 AS Uint32)));`;
    throw new Error('synthetic occupancy restore interruption');
  }), error => error?.message === 'Transaction failed.'
    && error.cause?.message === 'synthetic occupancy restore interruption');
  const afterRollback = (await sql`SELECT event_id, taken FROM fam_event_occupancy
    WHERE event_id = ${eventPending} OR event_id = ${eventOpen} OR event_id = ${eventZero};`)[0];
  assert.deepEqual(afterRollback.map(row => [row.event_id, Number(row.taken)]).sort((a, b) => a[0].localeCompare(b[0])),
    valid.occupancy.map(row => [row.event_id, row.taken]).sort((a, b) => a[0].localeCompare(b[0])));

  console.log('YDB_SYNTHETIC_EVENT_OCCUPANCY_PASS: registration mapping, source counter reconciliation, target rows and rollback verified');
} finally {
  try {
    if (connected) await sql.begin(async tx => {
      for (const eventId of [eventPending, eventOpen, eventZero]) {
        await tx`DELETE FROM fam_event_registrations WHERE event_id = ${eventId};`;
        await tx`DELETE FROM fam_event_occupancy WHERE event_id = ${eventId};`;
      }
    });
  } finally {
    await driver.close();
  }
}
