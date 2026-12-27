import test from 'node:test';
import assert from 'node:assert/strict';
import { readStableLegacyImage } from './stable-legacy-image-read.mjs';

test('copies the first read and rejects changed bytes or MIME before staging', async () => {
  const bytes = Buffer.from('first');
  let calls = 0;
  await assert.rejects(readStableLegacyImage(async () => {
    if (++calls === 2) bytes.write('other');
    return { bytes, contentType: 'image/png' };
  }, {}), /LEGACY_IMAGE_CHANGED_DURING_READ/);
  calls = 0;
  await assert.rejects(readStableLegacyImage(async () => ({
    bytes: Buffer.from('same'), contentType: ++calls === 1 ? 'image/png' : 'image/jpeg',
  }), {}), /LEGACY_IMAGE_CHANGED_DURING_READ/);
  const result = await readStableLegacyImage(async () => ({ bytes, contentType: 'image/png' }), {});
  bytes.fill(0);
  assert.equal(result.bytes.toString(), 'other');
});

test('idea imports reject changing source images before writing target objects', async () => {
  const { mapLegacyIdeaImages } = await import('./idea-image-migration.mjs');
  const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const image = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let reads = 0, writes = 0;
  const result = await mapLegacyIdeaImages([{ id, user_id: user, school_id: 'school',
    created_at: '2026-11-27T08:59:58Z', image_paths: [user + '/idea_' + image + '.png'] }], {
    profiles: [{ user_id: user, school_id: 'school' }],
    readSourceObject: async () => ({ bytes: Buffer.from(String(++reads)), contentType: 'image/png' }),
    mediaStore: { async put() { writes++; }, async get() {} },
  });
  assert.equal(result.code, 'IDEA_IMAGE_TRANSFER_FAILED');
  assert.equal(reads, 2);
  assert.equal(writes, 0);
});

test('listing imports reject changing source images before writing target objects', async () => {
  const { mapLegacyListingsWithMedia } = await import('./listing-migration.mjs');
  const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const row = { id, user_id: user, title: 'Учебник', category: 'Учёба',
    description: 'Синтетическое объявление', price_text: '0', status: 'active',
    created_at: '2026-11-27T08:59:58.123456Z',
    image_url: `https://storage.example/storage/v1/object/public/listings-images/listing_${user}_${id}.png`,
    city: null, school_id: null, is_event: false, max_seats: 0, event_date: null, event_time: null,
    event_type: null, moderation_status: 'approved', photo_status: 'approved' };
  let reads = 0, writes = 0;
  const result = await mapLegacyListingsWithMedia([row], {
    profiles: [{ user_id: user, school_id: 'school' }], sourceOrigin: 'https://storage.example',
    readSourceObject: async () => ({ bytes: Buffer.from(String(++reads)), contentType: 'image/png' }),
    mediaStore: { async put() { writes++; }, async get() {} },
  });
  assert.equal(result.code, 'LISTING_MEDIA_TRANSFER_FAILED');
  assert.equal(reads, 2);
  assert.equal(writes, 0);
});
