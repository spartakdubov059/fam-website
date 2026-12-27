import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { stageLegacyEventMedia } from './legacy-event-media-staging.mjs';
import { legacyEventRowDigest } from './legacy-event-migration.mjs';

const organizer = '22222222-2222-4222-8222-222222222222';
const targetUser = '33333333-3333-4333-8333-333333333333';
const event = { id: '44444444-4444-4444-8444-444444444444', school_id: '11111111-1111-4111-8111-111111111111',
  organizer_id: organizer, title: 'Встреча', description: 'Синтетическое событие',
  image_url: `https://source.example.invalid/storage/v1/object/public/event-images/${organizer}/event/photo.png`,
  city: 'Москва', participants_needed: 10, status: 'pending', event_date: '2026-12-10T12:00:00Z', created_at: '2026-11-30T09:00:00Z' };
const reviewDecision = { source_digest: legacyEventRowDigest(event), target_school_id: 'synthetic-school', target_user_id: targetUser,
  event_type: 'limited', max_seats: 10, participants_needed_resolution: 'confirmed_max_seats',
  source_status_resolution: 'pending_candidate_import_hidden', target_price_text: '', target_status: 'hidden',
  event_date: '2026-12-10', event_time: '12:00', image_disposition: 'private_media_verified',
  duplicate_listing_id: null, reviewed_by: targetUser };
const png = Buffer.from('synthetic-png');
const imageStore = overrides => ({ put: async () => ({ key: `pending/${targetUser}/${randomUUID()}.webp`,
  contentType: 'image/webp', bytes: Buffer.byteLength('synthetic-webp'), sha256: createHash('sha256').update('synthetic-webp').digest('hex'),
  sourceSha256: createHash('sha256').update(png).digest('hex'), created: true, ...overrides }),
  get: async () => Buffer.from('synthetic-webp'), delete: async () => {} });
const options = overrides => ({ reviewDecision, targetUserId: targetUser, sourceOrigin: 'https://source.example.invalid',
  readSourceObject: async input => { assert.deepEqual(input, { bucket: 'event-images',
    key: `${organizer}/event/photo.png`, userId: organizer }); return { bytes: png, contentType: 'image/png' }; },
  mediaStore: imageStore(), ...overrides });

test('stages an explicitly reviewed event image into the private listing review path', async () => {
  const result = await stageLegacyEventMedia(event, options());
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.live_cutover_authorized, false);
  assert.equal(result.media.event_id, event.id);
  assert.equal(result.media.user_id, targetUser);
  assert.equal(result.media.source_url, event.image_url);
  assert.equal(result.media.source_review_status, 'manual_review');
  assert.match(result.media.image_key, new RegExp(`^pending/${targetUser}/[a-f0-9-]{36}\\.webp$`));
});

test('requires a digest-bound explicit review and source owner path matching the event organizer', async () => {
  assert.equal((await stageLegacyEventMedia(event, options({ reviewDecision: null }))).code,
    'INVALID_LEGACY_EVENT_MEDIA_INPUT');
  assert.equal((await stageLegacyEventMedia(event, options({ reviewDecision: { ...reviewDecision, source_digest: '0'.repeat(64) } }))).code,
    'INVALID_LEGACY_EVENT_MEDIA_INPUT');
  let sourceReads = 0;
  assert.equal((await stageLegacyEventMedia(event, options({
    reviewDecision: { ...reviewDecision, target_status: 'active' },
    readSourceObject: async () => { sourceReads++; return { bytes: png, contentType: 'image/png' }; },
  }))).code, 'LEGACY_EVENT_REVIEW_PRECHECK_FAILED');
  assert.equal(sourceReads, 0, 'an incompletely reviewed event must fail before reading its photo');
  const mismatched = { ...event, image_url: event.image_url.replace(organizer, targetUser) };
  assert.equal((await stageLegacyEventMedia(mismatched, options({
    reviewDecision: { ...reviewDecision, source_digest: legacyEventRowDigest(mismatched) },
  }))).code, 'INVALID_LEGACY_EVENT_IMAGE_REFERENCE');
});

test('rejects unsafe URLs, unsupported bytes, and target readback drift', async () => {
  const externalUrl = { ...event, image_url: event.image_url.replace('source.example.invalid', 'other.example.invalid') };
  assert.equal((await stageLegacyEventMedia(externalUrl, options({
    reviewDecision: { ...reviewDecision, source_digest: legacyEventRowDigest(externalUrl) },
  }))).code, 'INVALID_LEGACY_EVENT_IMAGE_REFERENCE');
  assert.equal((await stageLegacyEventMedia(event, options({ readSourceObject: async () => ({ bytes: png, contentType: 'image/svg+xml' }) }))).code,
    'INVALID_LEGACY_EVENT_IMAGE_OBJECT');
  assert.equal((await stageLegacyEventMedia(event, options({ mediaStore: imageStore({ sha256: '0'.repeat(64) }) }))).code,
    'LEGACY_EVENT_IMAGE_READBACK_MISMATCH');
});

test('a changing event image is rejected before target storage is written', async () => {
  let reads = 0, writes = 0;
  const result = await stageLegacyEventMedia(event, options({
    readSourceObject: async () => ({ bytes: Buffer.from(String(++reads)), contentType: 'image/png' }),
    mediaStore: { async put() { writes++; }, async get() {} },
  }));
  assert.equal(result.code, 'LEGACY_EVENT_IMAGE_READ_FAILED');
  assert.equal(reads, 2);
  assert.equal(writes, 0);
});
