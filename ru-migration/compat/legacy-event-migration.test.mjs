import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mapLegacyEvents, toLegacyEventListingImportPlan } from './legacy-event-migration.mjs';

const school = '11111111-1111-4111-8111-111111111111';
const organizer = '22222222-2222-4222-8222-222222222222';
const reviewer = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const source = Object.freeze({ id, school_id: school, organizer_id: organizer, title: 'Встреча выпускников',
  description: 'Синтетическое событие', image_url: null, city: 'Москва', participants_needed: 20,
  status: 'pending', event_date: '2026-12-10T12:00:00+03:00', created_at: '2026-11-30T09:00:00Z' });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const decision = (row = source, overrides = {}) => ({ source_digest: digest(row), target_school_id: school,
  target_user_id: organizer, event_type: 'limited', max_seats: 20, participants_needed_resolution: 'confirmed_max_seats',
  source_status_resolution: `${row.status}_candidate_import_hidden`, target_price_text: '', target_status: 'hidden', event_date: '2026-12-10',
  event_time: '12:00', image_disposition: 'no_image_confirmed', duplicate_listing_id: null, reviewed_by: reviewer, ...overrides });
const run = (rows = [source], decisions = rows.map(row => decision(row)), existingListingIds = new Set()) =>
  mapLegacyEvents(rows, decisions, { existingListingIds });

test('requires row-digest-bound decisions and leaves reviewed events hidden', () => {
  const result = run();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.live_import_authorized, false);
  assert.equal(result.events[0].id, id);
  assert.equal(result.events[0].status, 'hidden');
  assert.equal(result.events[0].photo_status, 'none');
  assert.deepEqual(result.events[0].source_snapshot, source, 'planning output preserves the complete source row for explicit archive handling');
  assert.match(result.inventory_sha256, /^[a-f0-9]{64}$/);
  const staleDecision = { ...decision(), event_time: '13:00' };
  staleDecision.source_digest = digest({ ...source, title: 'другая исходная запись' });
  assert.equal(run([source], [staleDecision]).code, 'EVENT_REVIEW_DECISION_MISSING_OR_STALE');
});

test('fails closed for missing decisions, ID conflicts, and unsupported or unreviewed source statuses', () => {
  assert.equal(run([source], []).code, 'INVALID_LEGACY_EVENT_INPUT');
  assert.equal(run([source], [decision()], new Set([id])).code, 'LEGACY_EVENT_ID_CONFLICT');
  assert.equal(run([source], [decision(source, { target_status: 'active' })]).code, 'EVENT_MUST_REMAIN_HIDDEN');
  const representedListing = '55555555-5555-4555-8555-555555555555';
  assert.equal(run([source], [decision(source, { duplicate_listing_id: representedListing })]).code,
    'EVENT_DUPLICATE_REVIEW_TARGET_MISSING');
  assert.equal(run([source], [decision(source, { duplicate_listing_id: representedListing })], new Set([representedListing])).code,
    'EVENT_ALREADY_REPRESENTED_BY_LISTING');
  const unexpected = { ...source, status: 'unexpected' };
  assert.equal(run([unexpected], [decision(unexpected)]).code, 'EVENT_SOURCE_STATUS_SEMANTICS_UNVERIFIED');
  for (const status of ['rejected', 'cancelled', 'completed']) {
    const historical = { ...source, status };
    assert.equal(run([historical], [decision(historical)]).code, 'EVENT_SOURCE_STATUS_SEMANTICS_UNVERIFIED');
  }
});

test('requires explicit image reconciliation and marks a verified image for fresh private review', () => {
  const withImage = { ...source, image_url: 'https://legacy.invalid/private/event.png' };
  assert.equal(run([withImage], [decision(withImage)]).code, 'EVENT_MEDIA_IMPORT_REQUIRES_LISTING_MEDIA_BINDING');
  assert.equal(run([withImage], [decision(withImage, { image_disposition: 'private_media_verified' })]).code,
    'EVENT_MEDIA_IMPORT_REQUIRES_LISTING_MEDIA_BINDING');
  const media = { event_id: id, source_url: withImage.image_url, user_id: organizer,
    image_key: `pending/${organizer}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp`,
    source_sha256: 'a'.repeat(64), target_sha256: 'b'.repeat(64), byte_length: 128,
    source_review_status: 'manual_review', source_review_created_at: source.created_at };
  const mappedWithMedia = mapLegacyEvents([withImage], [decision(withImage, { image_disposition: 'private_media_verified' })],
    { existingListingIds: new Set(), eventMedia: [media] });
  assert.equal(mappedWithMedia.ok, true, JSON.stringify(mappedWithMedia));
  assert.equal(mappedWithMedia.events[0].status, 'hidden');
  assert.equal(mappedWithMedia.events[0].photo_status, 'pending');
  const plan = toLegacyEventListingImportPlan(mappedWithMedia);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.code, 'LISTING_MEDIA_MAPPING_READY');
  assert.equal(plan.listings[0].image_key, media.image_key);
  assert.deepEqual(plan.listing_media, [{ listing_id: id, user_id: organizer, image_key: media.image_key,
    source_sha256: media.source_sha256, target_sha256: media.target_sha256, byte_length: media.byte_length,
    source_review_status: 'manual_review', source_review_created_at: source.created_at }]);
  assert.equal(mapLegacyEvents([withImage], [decision(withImage, { image_disposition: 'private_media_verified' })],
    { existingListingIds: new Set(), eventMedia: [{ ...media, source_url: 'https://attacker.invalid/image.png' }] }).code,
  'EVENT_MEDIA_IMPORT_REQUIRES_LISTING_MEDIA_BINDING');
  assert.equal(mapLegacyEvents([source], [decision(source)], { existingListingIds: new Set(),
    eventMedia: [{ ...media, event_id: '77777777-7777-4777-8777-777777777777' }] }).code,
    'LEGACY_EVENT_MEDIA_ORPHANED');
});

test('does not infer school, organizer, capacity, or local event time', () => {
  const resolvedIdentity = run([source], [decision(source, { target_school_id: 'lyceum_3',
    target_user_id: '66666666-6666-4666-8666-666666666666' })]);
  assert.equal(resolvedIdentity.ok, true, JSON.stringify(resolvedIdentity));
  const resolvedPlan = toLegacyEventListingImportPlan(resolvedIdentity);
  assert.equal(resolvedPlan.listings[0].school_id, 'lyceum_3');
  assert.equal(resolvedPlan.listings[0].user_id, '66666666-6666-4666-8666-666666666666');
  assert.equal(run([source], [decision(source, { event_type: 'open', max_seats: 0 })]).code,
    'EVENT_CAPACITY_SOURCE_RECONCILIATION_REQUIRED');
  assert.equal(run([source], [decision(source, { participants_needed_resolution: 'unverified' })]).code,
    'EVENT_CAPACITY_SOURCE_RECONCILIATION_REQUIRED');
  const noCapacitySource = { ...source, participants_needed: null };
  assert.equal(run([noCapacitySource], [decision(noCapacitySource, { participants_needed_resolution: 'not_provided',
    event_type: 'open', max_seats: 0 })]).ok, true);
  assert.equal(run([noCapacitySource], [decision(noCapacitySource, { participants_needed_resolution: 'not_provided',
    event_type: 'limited', max_seats: 5 })]).code, 'EVENT_CAPACITY_SOURCE_RECONCILIATION_REQUIRED');
  const noLocalTime = run([source], [decision(source, { event_date: null, event_time: null })]);
  assert.equal(noLocalTime.code, 'EVENT_DATE_ARCHIVE_ONLY_REQUIRES_SEPARATE_ROUTE');
  const missingSourceDate = { ...source, event_date: null };
  assert.equal(run([missingSourceDate], [decision(missingSourceDate, { event_date: '2026-12-10', event_time: '12:00' })]).code,
    'EVENT_DATE_DECISION_MISMATCH');
  assert.equal(run([{ ...source, event_date: '2026-02-31T12:00:00Z' }],
    [decision({ ...source, event_date: '2026-02-31T12:00:00Z' })]).code, 'INVALID_LEGACY_EVENT_ROW');
});

test('accepts empty source inventory with an explicit empty review plan', () => {
  const result = run([], []);
  assert.equal(result.ok, true);
  assert.deepEqual(result.events, []);
});

test('treats a legacy empty image URL as no image consistently in the review plan', () => {
  const noImageUrl = { ...source, image_url: '' };
  const mapped = run([noImageUrl], [decision(noImageUrl)]);
  assert.equal(mapped.ok, true);
  assert.equal(toLegacyEventListingImportPlan(mapped).ok, true);
});

test('projects a no-photo event into the existing listing importer shape without changing its ID or city', () => {
  const mapped = run();
  const plan = toLegacyEventListingImportPlan(mapped);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.live_import_authorized, false);
  assert.equal(plan.listings[0].id, source.id);
  assert.equal(plan.listings[0].status, 'hidden');
  assert.equal(plan.listings[0].city, source.city);
  assert.equal(plan.listings[0].price_text, '');
  assert.equal(toLegacyEventListingImportPlan({ ...mapped, live_import_authorized: true }).code,
    'INVALID_LEGACY_EVENT_REVIEW_PLAN');
  assert.equal(toLegacyEventListingImportPlan({ ...mapped, events: [{ ...mapped.events[0], image_key: 'legacy/key' }] }).code,
    'LEGACY_EVENT_PLAN_NOT_IMPORTABLE');
  assert.equal(toLegacyEventListingImportPlan({ ...mapped, events: [{ ...mapped.events[0], title: 'Unreviewed mutation' }] }).code,
    'LEGACY_EVENT_PLAN_NOT_IMPORTABLE');
  assert.equal(toLegacyEventListingImportPlan({ ...mapped, inventory_sha256: '0'.repeat(64) }).code,
    'LEGACY_EVENT_INVENTORY_DIGEST_MISMATCH');
});
