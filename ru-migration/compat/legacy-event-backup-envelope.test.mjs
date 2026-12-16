import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeLegacyEventSnapshot, decodeLegacyEventSnapshot } from './legacy-event-backup-envelope.mjs';
import { legacyEventSourceSnapshotDigest } from './legacy-event-migration.mjs';

const event = Object.freeze({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  school_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', organizer_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  title: 'Synthetic event', description: 'Synthetic description', image_url: 'https://legacy.invalid/synthetic.png',
  city: 'Москва', participants_needed: 15, status: 'historical_review',
  event_date: '2026-12-10T12:15:00.123456+03:00', created_at: '2026-11-30T09:00:00Z' });
const snapshot = rows => ({ rows, source_digest: legacyEventSourceSnapshotDigest(rows) });
const key = Buffer.alloc(32, 0x5a);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

test('encodes and restores every legacy event field with independent archive and inventory digests', () => {
  const encoded = encodeLegacyEventSnapshot(snapshot([event]), key);
  assert.equal(encoded.ok, true, JSON.stringify(encoded));
  assert.equal(encoded.row_count, 1);
  assert.equal(encoded.live_import_authorized, false);
  assert.equal(encoded.bytes.includes(Buffer.from(event.description)), false, 'archive payload must not be stored in plaintext');
  const restored = decodeLegacyEventSnapshot(encoded.bytes, encoded.sha256, key);
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.deepEqual(restored.rows, [event]);
  assert.equal(restored.source_digest, snapshot([event]).source_digest);
  assert.equal(restored.live_import_authorized, false);
});

test('uses a fresh nonce for each encryption of the same snapshot', () => {
  const first = encodeLegacyEventSnapshot(snapshot([event]), key);
  const second = encodeLegacyEventSnapshot(snapshot([event]), key);
  assert.equal(first.ok, true); assert.equal(second.ok, true);
  assert.notDeepEqual(first.bytes, second.bytes);
  assert.deepEqual(decodeLegacyEventSnapshot(first.bytes, first.sha256, key).rows, [event]);
  assert.deepEqual(decodeLegacyEventSnapshot(second.bytes, second.sha256, key).rows, [event]);
});

test('rejects altered, malformed, oversized and schema-drifted archives', () => {
  const encoded = encodeLegacyEventSnapshot(snapshot([event]), key);
  const changed = Buffer.from(encoded.bytes); changed[changed.length - 2] ^= 1;
  assert.equal(decodeLegacyEventSnapshot(changed, encoded.sha256, key).code, 'LEGACY_EVENT_ARCHIVE_DIGEST_MISMATCH');
  assert.equal(decodeLegacyEventSnapshot(Buffer.from('{'), '0'.repeat(64), key).code, 'LEGACY_EVENT_ARCHIVE_DIGEST_MISMATCH');
  assert.equal(encodeLegacyEventSnapshot(snapshot([event])).code, 'LEGACY_EVENT_ARCHIVE_KEY_REQUIRED');
  assert.equal(decodeLegacyEventSnapshot(encoded.bytes, encoded.sha256, Buffer.alloc(32, 0x33)).code,
    'LEGACY_EVENT_ARCHIVE_AUTHENTICATION_FAILED');
  const envelope = JSON.parse(encoded.bytes.toString('utf8'));
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64'); ciphertext[0] ^= 1;
  envelope.ciphertext = ciphertext.toString('base64');
  const forgedDigest = Buffer.from(JSON.stringify(envelope));
  assert.equal(decodeLegacyEventSnapshot(forgedDigest, hash(forgedDigest), key).code,
    'LEGACY_EVENT_ARCHIVE_AUTHENTICATION_FAILED');
  assert.equal(encodeLegacyEventSnapshot({ ...snapshot([event]), source_digest: '0'.repeat(64) }, key).code,
    'INVALID_LEGACY_EVENT_SNAPSHOT');
  assert.equal(encodeLegacyEventSnapshot(snapshot([{ ...event, unknown_new_field: true }]), key).code,
    'INVALID_LEGACY_EVENT_SNAPSHOT');
  const nonJson = { ...event, participants_needed: 1n };
  assert.equal(encodeLegacyEventSnapshot(snapshot([nonJson]), key).code, 'INVALID_LEGACY_EVENT_SNAPSHOT');
  assert.equal(decodeLegacyEventSnapshot(Buffer.alloc(8 * 1024 * 1024 + 1), '0'.repeat(64), key).code,
    'INVALID_LEGACY_EVENT_ARCHIVE_INPUT');
});

test('supports an empty but explicitly digested source snapshot', () => {
  const encoded = encodeLegacyEventSnapshot(snapshot([]), key);
  assert.equal(encoded.ok, true);
  assert.deepEqual(decodeLegacyEventSnapshot(encoded.bytes, encoded.sha256, key).rows, []);
});
