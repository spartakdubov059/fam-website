// Derive the target event counter from already mapped registrations and compare
// it with the source counter table. This is a pure mapper: no reads or writes.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STATUSES = new Set(['pending', 'confirmed', 'rejected', 'cancelled']);
const EVENT_TYPES = new Set(['open', 'request', 'limited']);
const REGISTRATION_FIELDS = ['event_id', 'user_id', 'school_id', 'status', 'legacy_source_id', 'created_at'];
const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const exact = (row, fields) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === fields.length && fields.every(field => Object.hasOwn(row, field));

function validTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const calendarDay = new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(Date.parse(value)) && Number.isFinite(calendarDay.getTime())
    && calendarDay.toISOString().slice(0, 10) === match[1];
}

/**
 * Derive occupancy rows only after source registrations and source occupancy
 * have both been captured from the same migration snapshot. Existing zero rows
 * are retained; missing zero rows remain absent, matching the source table.
 */
export function deriveLegacyEventOccupancy(input = {}) {
  if (!exact(input, ['events', 'registrations', 'sourceRows'])) return fail('INVALID_EVENT_OCCUPANCY_INPUT');
  const { events: eventRows, registrations, sourceRows } = input;
  if (!Array.isArray(eventRows) || eventRows.length > 10_000
      || !Array.isArray(registrations) || registrations.length > 10_000
      || !Array.isArray(sourceRows) || sourceRows.length > 10_000) return fail('INVALID_EVENT_OCCUPANCY_INPUT');

  const events = new Map();
  for (const event of eventRows) {
    if (!exact(event, ['event_id', 'event_type', 'max_seats'])
        || typeof event.event_id !== 'string' || !UUID.test(event.event_id)
        || !EVENT_TYPES.has(event.event_type)
        || !Number.isSafeInteger(event.max_seats) || event.max_seats < 0 || event.max_seats > 500
        || (event.event_type === 'limited' ? event.max_seats < 1 : event.max_seats !== 0)
        || events.has(event.event_id)) return fail('INVALID_EVENT_OCCUPANCY_EVENTS');
    events.set(event.event_id, Object.freeze({ event_type: event.event_type, max_seats: event.max_seats }));
  }

  const counts = new Map();
  const registrationIds = new Set();
  const pairs = new Set();
  for (const row of registrations) {
    if (!exact(row, REGISTRATION_FIELDS)
        || typeof row.event_id !== 'string' || !UUID.test(row.event_id)
        || typeof row.user_id !== 'string' || !UUID.test(row.user_id)
        || typeof row.legacy_source_id !== 'string' || !UUID.test(row.legacy_source_id)
        || typeof row.school_id !== 'string' || !row.school_id.trim()
        || !STATUSES.has(row.status)
        || (row.created_at !== null && !validTimestamp(row.created_at))) return fail('INVALID_MAPPED_EVENT_REGISTRATION');
    const event = events.get(row.event_id);
    if (!event) return fail('UNKNOWN_REGISTRATION_EVENT');
    const pair = JSON.stringify([row.event_id, row.user_id]);
    if (registrationIds.has(row.legacy_source_id) || pairs.has(pair)) return fail('DUPLICATE_EVENT_REGISTRATION');
    registrationIds.add(row.legacy_source_id);
    pairs.add(pair);
    if (row.status === 'pending' || row.status === 'confirmed') {
      const count = (counts.get(row.event_id) || 0) + 1;
      if (event.event_type === 'limited' && count > event.max_seats) return fail('EVENT_OCCUPANCY_CAPACITY_EXCEEDED');
      counts.set(row.event_id, count);
    }
  }

  const sourceCounts = new Map();
  for (const row of sourceRows) {
    if (!exact(row, ['event_id', 'taken'])
        || typeof row.event_id !== 'string' || !UUID.test(row.event_id)
        || !Number.isSafeInteger(row.taken) || row.taken < 0 || row.taken > 2_147_483_647) {
      return fail('INVALID_SOURCE_EVENT_OCCUPANCY');
    }
    if (!events.has(row.event_id)) return fail('UNKNOWN_SOURCE_OCCUPANCY_EVENT');
    if (sourceCounts.has(row.event_id)) return fail('DUPLICATE_SOURCE_EVENT_OCCUPANCY');
    sourceCounts.set(row.event_id, row.taken);
  }

  for (const [eventId, count] of counts) {
    if (sourceCounts.get(eventId) !== count) return fail('EVENT_OCCUPANCY_MISMATCH');
  }
  for (const [eventId, count] of sourceCounts) {
    if ((counts.get(eventId) || 0) !== count) return fail('EVENT_OCCUPANCY_MISMATCH');
  }

  const rows = [...sourceCounts].map(([event_id, taken]) => Object.freeze({ event_id, taken }))
    .sort((a, b) => a.event_id.localeCompare(b.event_id));
  return Object.freeze({ ok: true, code: 'EVENT_OCCUPANCY_DERIVATION_READY', rows: Object.freeze(rows),
    live_import_authorized: false });
}
