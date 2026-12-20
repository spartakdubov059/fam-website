import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { importLinkedRowBatches, supportsLinkedRowBatches } from './linked-row-batches.mjs';

const favoritePlan = count => ({
  ok: true, code: 'FAVORITE_MAPPING_READY', live_import_authorized: false,
  rows: Array.from({ length: count }, () => ({
    user_id: randomUUID(), listing_id: randomUUID(), legacy_source_id: randomUUID(), created_at: null,
  })),
});

test('large favorite plans resume after a failed chunk without duplicate inserts', async () => {
  const plan = favoritePlan(501), stored = new Set();
  let calls = 0, interrupt = true;
  const importer = { async importBatch(chunk) {
    calls++;
    if (interrupt && calls === 2) throw Error('interrupted');
    let inserted = 0, unchanged = 0;
    for (const row of chunk.rows) {
      if (stored.has(row.legacy_source_id)) unchanged++;
      else { stored.add(row.legacy_source_id); inserted++; }
    }
    return { ok: true, inserted, unchanged };
  } };
  assert.equal((await importLinkedRowBatches('favorites', importer, plan)).code, 'LINKED_ROW_BATCH_UNAVAILABLE');
  assert.equal(stored.size, 250);
  interrupt = false;
  const resumed = await importLinkedRowBatches('favorites', importer, plan);
  assert.deepEqual([resumed.inserted, resumed.unchanged, stored.size], [251, 250, 501]);
  const replay = await importLinkedRowBatches('favorites', importer, plan);
  assert.deepEqual([replay.inserted, replay.unchanged], [0, 501]);
});

test('cross-chunk duplicates and invalid rows are rejected before any write', async () => {
  const plan = favoritePlan(501);
  plan.rows[500].legacy_source_id = plan.rows[0].legacy_source_id;
  let calls = 0;
  const importer = { async importBatch() { calls++; } };
  assert.equal((await importLinkedRowBatches('favorites', importer, plan)).code, 'DUPLICATE_FAVORITE_IMPORT_ROW');
  assert.equal(calls, 0);
  assert.equal(supportsLinkedRowBatches('listings'), false);
  assert.equal((await importLinkedRowBatches('listings', importer, plan)).code, 'INVALID_LINKED_ROW_BATCHES');
});

test('message and notification plans preserve their domain validation and reject incomplete counts', async () => {
  const user = randomUUID(), peer = randomUUID(), id = randomUUID(), time = '2026-01-01T00:00:00Z';
  const messages = { ok: true, code: 'MESSAGE_MAPPING_READY', live_import_authorized: false,
    rows: [{ id, sender_id: user, receiver_id: peer, school_id: 'school', listing_id: '', body: 'Тест', is_read: false, created_at: time }] };
  const notices = { ok: true, code: 'NOTIFICATION_READ_MAPPING_READY', live_import_authorized: false,
    rows: [{ user_id: user, notification_key: 'synthetic:key', read_at: time }] };
  for (const [name, plan] of [['messages', messages], ['notification_reads', notices]]) {
    const result = await importLinkedRowBatches(name, { async importBatch() {
      return { ok: true, inserted: 0, unchanged: 0 };
    } }, plan);
    assert.equal(result.code, 'LINKED_ROW_BATCH_COUNT_MISMATCH');
  }
});

test('reviewed feedback, safety and administrative history validate across chunks', async () => {
  const user = randomUUID(), listing = randomUUID(), time = '2026-01-01T00:00:00Z';
  const cases = [
    ['feedback', 'FEEDBACK_MAPPING_READY', () => ({
      id: randomUUID(), event_id: listing, user_id: user, stars: 5, text: null, created_at: time,
    }), row => row.id],
    ['safety_incidents', 'SAFETY_INCIDENT_MAPPING_READY', i => ({
      school_id: 'synthetic', pair_fingerprint: 'a'.repeat(64), source_kind: 'message',
      category: 'unclear_safety_signal', incident_id: randomUUID(), severity: 'medium',
      created_at: time, reviewed_at: null, reviewed_by: null, actor_id: null, target_id: null,
      source_origin: null, evidence_excerpt: null,
    }), row => row.incident_id],
    ['school_admin_audit', 'SCHOOL_ADMIN_AUDIT_MAPPING_READY', () => ({
      event_id: randomUUID(), school_id: 'synthetic', actor_id: user, target_id: listing,
      action: 'role_granted', previous_role: 'student', created_at: time,
    }), row => row.event_id],
  ];
  for (const [name, code, make, key] of cases) {
    const plan = { ok: true, code, live_import_authorized: false, rows: Array.from({ length: 501 }, make) };
    const stored = new Set();
    let calls = 0, interrupt = true;
    const importer = { async importBatch(chunk) {
      if (++calls === 2 && interrupt) throw Error('interrupted');
      let inserted = 0, unchanged = 0;
      for (const row of chunk.rows) {
        if (stored.has(key(row))) unchanged++;
        else { stored.add(key(row)); inserted++; }
      }
      return { ok: true, inserted, unchanged };
    } };
    assert.equal((await importLinkedRowBatches(name, importer, plan)).ok, false);
    assert.equal(stored.size, 250);
    interrupt = false;
    const resumed = await importLinkedRowBatches(name, importer, plan);
    assert.deepEqual([resumed.inserted, resumed.unchanged, stored.size], [251, 250, 501]);
    plan.rows[500] = plan.rows[0];
    const before = calls;
    assert.equal((await importLinkedRowBatches(name, importer, plan)).ok, false);
    assert.equal(calls, before);
  }
});
