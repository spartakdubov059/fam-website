import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import sharp from 'sharp';
import { verifySyntheticS3Signature, verifySyntheticS3PresignedGet } from './synthetic-s3-signature.mjs';
import { createS3PendingImageStore } from '../app/backend/media/s3-pending-store.mjs';
import { importLegacyEventImageBatch } from './legacy-event-image-import.mjs';
import { stageLegacyEventMedia } from './legacy-event-media-staging.mjs';
import { legacyEventRowDigest, mapLegacyEvents, toLegacyEventListingImportPlan } from './legacy-event-migration.mjs';

const userId = '11111111-1111-4111-8111-111111111111';
const objects = new Map();
const requests = [];
let corruptNextRead = false;
const credentials = { accessKeyId: 'synthetic-access-key', secretAccessKey: 'synthetic-secret-key', region: 'ru-central1' };
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&apos;');

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    const [, bucket, ...keyParts] = url.pathname.split('/');
    const key = keyParts.map(decodeURIComponent).join('/');
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) { response.writeHead(413); response.end(); return; }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    if (bucket !== 'fam-synthetic-private' || !(verifySyntheticS3Signature(request, body, credentials)
        || verifySyntheticS3PresignedGet(request, credentials))) {
      response.writeHead(403, { 'content-type': 'application/xml' });
      response.end('<Error><Code>AccessDenied</Code></Error>');
      return;
    }
    requests.push({ method: request.method, bucket, key, authorization: request.headers.authorization,
      contentType: request.headers['content-type'], encryption: request.headers['x-amz-server-side-encryption'],
      ifNoneMatch: request.headers['if-none-match'] });
    if (request.method === 'PUT') {
      // Verify that the signature binds both the payload and the object path.
      assert.equal(verifySyntheticS3Signature(request, Buffer.concat([body, Buffer.from('tamper')]), credentials), false);
      assert.equal(verifySyntheticS3Signature({ method: request.method, url: request.url + '-tampered',
        headers: request.headers }, body, credentials), false);
      if (!key || request.headers['x-amz-server-side-encryption'] !== 'AES256') {
        response.writeHead(400, { 'content-type': 'application/xml' });
        response.end('<Error><Code>InvalidRequest</Code></Error>');
        return;
      }
      if (request.headers['if-none-match'] === '*' && objects.has(key)) {
        response.writeHead(412, { 'content-type': 'application/xml' });
        response.end('<Error><Code>PreconditionFailed</Code><Message>Object already exists</Message></Error>');
        return;
      }
      objects.set(key, { body, contentType: request.headers['content-type'] || 'application/octet-stream' });
      response.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` });
      response.end();
      return;
    }
    if (request.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') || '';
      const matching = [...objects.entries()].filter(([objectKey]) => objectKey.startsWith(prefix));
      const contents = matching.map(([objectKey, item]) => `<Contents><Key>${xml(objectKey)}</Key><Size>${item.body.length}</Size><ETag>"${createHash('md5').update(item.body).digest('hex')}"</ETag><StorageClass>STANDARD</StorageClass></Contents>`).join('');
      response.writeHead(200, { 'content-type': 'application/xml' });
      response.end(`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>fam-synthetic-private</Name><Prefix>${xml(prefix)}</Prefix><KeyCount>${matching.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
      return;
    }
    if (request.method === 'HEAD' && key) {
      const item = objects.get(key);
      if (!item) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'content-type': item.contentType, 'content-length': item.body.length });
      response.end(); return;
    }
    if (request.method === 'GET' && key) {
      const item = objects.get(key);
      if (!item) {
        response.writeHead(404, { 'content-type': 'application/xml' });
        response.end('<Error><Code>NoSuchKey</Code></Error>');
        return;
      }
      const body = Buffer.from(item.body);
      if (corruptNextRead) { body[0] ^= 1; corruptNextRead = false; }
      response.writeHead(200, { 'content-type': item.contentType, 'content-length': body.length,
        etag: `"${createHash('md5').update(item.body).digest('hex')}"` });
      response.end(body);
      return;
    }
    if (request.method === 'DELETE' && key) {
      objects.delete(key);
      response.writeHead(204);
      response.end();
      return;
    }
    response.writeHead(400, { 'content-type': 'application/xml' });
    response.end('<Error><Code>NotImplemented</Code></Error>');
  } catch {
    response.writeHead(500, { 'content-type': 'application/xml' });
    response.end('<Error><Code>InternalError</Code></Error>');
  }
});

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address();
const store = createS3PendingImageStore({
  FAM_RU_S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
  FAM_RU_S3_BUCKET: 'fam-synthetic-private',
  FAM_RU_S3_ACCESS_KEY_ID: 'synthetic-access-key',
  FAM_RU_S3_SECRET_ACCESS_KEY: 'synthetic-secret-key',
  FAM_RU_S3_REGION: 'ru-central1',
});

try {
  // A plausible-looking authorization header must not grant access.
  const forged = await fetch(`http://127.0.0.1:${address.port}/fam-synthetic-private`, {
    headers: { authorization: 'AWS4-HMAC-SHA256 Credential=synthetic-access-key/20261227/ru-central1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=' + '0'.repeat(64),
      'x-amz-date': '20261227T000000Z', 'x-amz-content-sha256': createHash('sha256').update('').digest('hex') },
  });
  assert.equal(forged.status, 403, 'forged signatures must be rejected');
  const jpeg = await sharp({ create: { width: 48, height: 32, channels: 3, background: '#336699' } }).jpeg().toBuffer();
  const uploaded = await store.put({ userId, bytes: jpeg, contentType: 'image/jpeg' });
  assert.match(uploaded.key, new RegExp(`^pending/${userId}/[0-9a-f-]{36}\\.webp$`, 'i'));
  const stored = objects.get(uploaded.key);
  assert.ok(stored);
  assert.equal(stored.contentType, 'image/webp');
  assert.equal((await sharp(stored.body).metadata()).format, 'webp');
  assert.equal(uploaded.bytes, stored.body.length);

  const downloaded = await store.get(uploaded.key);
  assert.deepEqual(downloaded, stored.body);
  assert.deepEqual(await store.listUserObjects(userId), [uploaded.key]);
  assert.deepEqual(await store.listAccountObjects(userId, []), [uploaded.key]);
  assert.equal(await store.delete(uploaded.key), true);
  assert.deepEqual(await store.listUserObjects(userId), []);
  assert.deepEqual(requests.map(item => item.method), ['PUT', 'GET', 'GET', 'GET', 'GET', 'DELETE', 'GET']);
  assert.ok(requests.every(item => item.authorization?.startsWith('AWS4-HMAC-SHA256 ')));
  assert.equal(requests.filter(item => item.method === 'PUT')[0].encryption, 'AES256');

  // Restore an actual WebP through signed HTTP. A bad readback must fail
  // without deleting the object, and the same restore must be retryable.
  const restoreInput = { key: uploaded.key, bytes: downloaded,
    sha256: createHash('sha256').update(downloaded).digest('hex') };
  corruptNextRead = true;
  await assert.rejects(() => store.putVerifiedPrivateImage(restoreInput), /checksum mismatch/);
  assert.ok(objects.has(uploaded.key));
  assert.equal(await store.putVerifiedPrivateImage(restoreInput), false);
  assert.deepEqual(await store.get(uploaded.key), downloaded);
  await store.delete(uploaded.key, userId);

  const event = { id: '22222222-2222-4222-8222-222222222222', school_id: '33333333-3333-4333-8333-333333333333',
    organizer_id: userId, title: 'Синтетическое мероприятие с фото', description: 'Тестовый текст',
    image_url: `https://source.synthetic.invalid/storage/v1/object/public/event-images/${userId}/event/photo.jpg`,
    city: 'Синтетический город', participants_needed: 12, status: 'pending',
    event_date: '2026-12-10T12:15:00.123456Z', created_at: '2026-11-30T09:00:00.654321Z' };
  const decision = { source_digest: legacyEventRowDigest(event), target_school_id: 'synthetic-school', target_user_id: userId,
    event_type: 'limited', max_seats: 12, participants_needed_resolution: 'confirmed_max_seats',
    source_status_resolution: 'pending_candidate_import_hidden', target_price_text: '', target_status: 'hidden',
    event_date: '2026-12-10', event_time: '12:15', image_disposition: 'private_media_verified',
    duplicate_listing_id: null, reviewed_by: userId };
  const staged = await stageLegacyEventMedia(event, { reviewDecision: decision, targetUserId: userId,
    sourceOrigin: 'https://source.synthetic.invalid', readSourceObject: async source => {
      assert.deepEqual(source, { bucket: 'event-images', key: `${userId}/event/photo.jpg`, userId });
      return { bytes: jpeg, contentType: 'image/jpeg' };
    }, mediaStore: store });
  assert.equal(staged.ok, true, JSON.stringify(staged));
  const stagedObject = objects.get(staged.media.image_key);
  assert.ok(stagedObject);
  assert.equal(stagedObject.contentType, 'image/webp');
  assert.equal((await sharp(stagedObject.body).metadata()).format, 'webp');
  assert.equal(staged.media.source_review_status, 'manual_review');
  const mappedEvent = mapLegacyEvents([event], [decision], { existingListingIds: new Set(), eventMedia: [staged.media] });
  const listingPlan = toLegacyEventListingImportPlan(mappedEvent);
  assert.equal(listingPlan.ok, true, JSON.stringify(listingPlan));
  assert.equal(listingPlan.listings[0].status, 'hidden');
  assert.equal(listingPlan.listings[0].photo_status, 'pending');
  assert.deepEqual(listingPlan.listing_media.map(media => ({ listing_id: media.listing_id, user_id: media.user_id,
    image_key: media.image_key, source_review_status: media.source_review_status })), [{ listing_id: event.id,
    user_id: userId, image_key: staged.media.image_key, source_review_status: 'manual_review' }]);
  assert.equal(requests.filter(item => item.method === 'PUT' && item.key === staged.media.image_key).length, 1);
  assert.ok(requests.filter(item => item.method === 'PUT').every(item => item.encryption === 'AES256'));
  assert.equal(await store.delete(staged.media.image_key), true);

  const archivedBytes = await sharp({ create: { width: 24, height: 16, channels: 3, background: '#557799' } }).png().toBuffer();
  const archivedSourceKey = `${userId}/event-1/photo.png`;
  const archivedSha = createHash('sha256').update(archivedBytes).digest('hex');
  const archivedTargetKey = `legacy-event-images/${userId}/${createHash('sha256').update(archivedSourceKey).digest('hex').slice(0, 20)}-${archivedSha}.png`;
  const archivedInput = { source_key: archivedSourceKey, owner_id: userId, target_key: archivedTargetKey,
    content_type: 'image/png', size: archivedBytes.length, sha256: archivedSha, bytes: archivedBytes };
  const archivedFirst = await store.putArchivedEventImage(archivedInput);
  assert.deepEqual(archivedFirst, { target_key: archivedTargetKey, owner_id: userId, sha256: archivedSha, created: true });
  assert.deepEqual(objects.get(archivedTargetKey).body, archivedBytes);
  const signedUrl = await store.createArchivedEventImageUrl(userId, archivedTargetKey.split('/').at(-1));
  const signedLocation = new URL(signedUrl);
  const signedRequest = { method: 'GET', url: signedLocation.pathname + signedLocation.search,
    headers: { host: signedLocation.host } };
  assert.equal(verifySyntheticS3PresignedGet(signedRequest, credentials, Date.now() + 61_000), false,
    'an expired signed URL must not authorize access');
  assert.equal(verifySyntheticS3PresignedGet({ ...signedRequest, headers: { host: 'other.invalid' } }, credentials), false,
    'a signed URL must be bound to the storage host');
  const signedResponse = await fetch(signedUrl);
  assert.equal(signedResponse.status, 200, 'a private image needs a valid signed URL');
  assert.deepEqual(Buffer.from(await signedResponse.arrayBuffer()), archivedBytes);
  const alteredUrl = new URL(signedUrl);
  alteredUrl.searchParams.set('response-cache-control', 'public');
  assert.equal((await fetch(alteredUrl)).status, 403, 'altered signed response parameters must be rejected');
  const alteredKey = new URL(signedUrl);
  alteredKey.pathname += '-other';
  assert.equal((await fetch(alteredKey)).status, 403, 'a signed URL must not authorize another object');
  const archivedReplay = await store.putArchivedEventImage(archivedInput);
  assert.equal(archivedReplay.created, false, 'conditional retry must verify the stored object');
  assert.deepEqual(objects.get(archivedTargetKey).body, archivedBytes);
  assert.ok(requests.filter(item => item.key === archivedTargetKey && item.method === 'PUT')
    .every(item => item.ifNoneMatch === '*'), 'archived writes must use If-None-Match: *');

  const conflictingSourceKey = `${userId}/event-2/photo.png`;
  const conflictingTargetKey = `legacy-event-images/${userId}/${createHash('sha256').update(conflictingSourceKey).digest('hex').slice(0, 20)}-${archivedSha}.png`;
  const conflictingStoredBytes = Buffer.from('different synthetic object');
  objects.set(conflictingTargetKey, { body: conflictingStoredBytes, contentType: 'image/png' });
  await assert.rejects(() => store.putArchivedEventImage({ ...archivedInput,
    source_key: conflictingSourceKey, target_key: conflictingTargetKey }), /different or invalid bytes/);
  assert.deepEqual(objects.get(conflictingTargetKey).body, conflictingStoredBytes,
    'a conflicting pre-existing object must never be overwritten');

  const batchRows = [
    { key: `${userId}/event-10/photo.png`, bytes: archivedBytes },
    { key: `${userId}/event-11/photo.png`, bytes: Buffer.from(archivedBytes) },
  ];
  let batchCalls = 0;
  let batchInterrupted = false;
  const batchOptions = {
    targetProfileIds: new Set([userId]),
    inspectImage: async bytes => {
      const metadata = await sharp(bytes, { limitInputPixels: 20_000_000 }).metadata();
      return { format: metadata.format, width: metadata.width, height: metadata.height };
    },
    maxBytes: 16 * 1024 * 1024,
    maxTotalBytes: 128 * 1024 * 1024,
    putArchivedEventImage: async image => {
      batchCalls++;
      if (!batchInterrupted && batchCalls === 2) {
        batchInterrupted = true;
        throw new Error('synthetic batch interruption');
      }
      return store.putArchivedEventImage(image);
    },
  };
  const interruptedBatch = await importLegacyEventImageBatch(batchRows, batchOptions);
  assert.equal(interruptedBatch.code, 'EVENT_IMAGE_IMPORT_INTERRUPTED');
  assert.equal(interruptedBatch.imported.length, 1);
  assert.equal(interruptedBatch.next_index, 1);
  const resumedBatch = await importLegacyEventImageBatch(batchRows, batchOptions);
  assert.equal(resumedBatch.ok, true);
  assert.equal(resumedBatch.imported.length, 2);
  assert.equal(resumedBatch.imported[0].created, false);
  assert.equal(resumedBatch.imported[1].created, true);
  for (const item of resumedBatch.imported) {
    const actual = objects.get(item.target_key);
    assert.ok(actual, 'archived event image must exist in the S3 fixture');
    assert.equal(actual.contentType, 'image/png');
    assert.equal(createHash('sha256').update(actual.body).digest('hex'), item.sha256);
  }
  assert.equal(batchCalls, 4);
  // Exercise the same signed HTTP inventory and deletion used by account cleanup.
  const otherOwner = '22222222-2222-4222-8222-222222222222';
  const otherKey = archivedTargetKey.replace(userId, otherOwner);
  objects.set(otherKey, { body: archivedBytes, contentType: 'image/png' });
  const inventory = await store.listAccountObjects(userId, []);
  assert.ok(inventory.includes(archivedTargetKey));
  assert.ok(resumedBatch.imported.every(item => inventory.includes(item.target_key)));
  assert.ok(!inventory.includes(otherKey));
  await assert.rejects(() => store.delete(otherKey, userId), /invalid private image key/);
  await assert.rejects(() => store.delete(archivedTargetKey), /invalid private image key/);
  for (const key of inventory) await store.delete(key, userId);
  assert.deepEqual(await store.listAccountObjects(userId, []), []);
  assert.ok(objects.has(otherKey), 'another account must retain its archived photo');
  console.log('S3_SCOPED_ARCHIVED_ACCOUNT_CLEANUP_PASS');
  console.log('LEGACY_EVENT_IMAGE_BATCH_S3_INTERRUPTION_RESUME_PASS');
  console.log('ARCHIVED_EVENT_IMAGE_CONDITIONAL_REPLAY_PASS');
  console.log('S3_SYNTHETIC_HTTP_UPLOAD_READ_LIST_DELETE_PASS');
  console.log('LEGACY_EVENT_IMAGE_TO_PRIVATE_WEBP_LISTING_PLAN_PASS');
} finally {
  store.close();
  await new Promise(resolve => server.close(resolve));
}
