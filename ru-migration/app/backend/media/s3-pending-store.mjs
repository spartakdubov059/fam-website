import { isPrivateAccountMediaKey } from './account-media-keys.mjs';
import { createHash } from 'node:crypto';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, HeadObjectCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import sharp from 'sharp';
import { createPendingImageStore } from './pending-images.mjs';
import { createYandexBearerS3Client } from './yandex-bearer-s3.mjs';

const MAX_IMAGE_OBJECT_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVED_EVENT_IMAGE_BYTES = 16 * 1024 * 1024;
const ARCHIVE_FORMATS = Object.freeze({ jpeg: ['image/jpeg', 'jpg'], png: ['image/png', 'png'], webp: ['image/webp', 'webp'], gif: ['image/gif', 'gif'], avif: ['image/avif', 'avif'] });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARCHIVE_ID = /^([a-f0-9]{20})-([a-f0-9]{64})\.(jpg|png|webp|gif|avif)$/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');

async function readBoundedBody(body, maxBytes) {
  if (!body || typeof body[Symbol.asyncIterator] !== 'function') throw new Error('invalid private image object');
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of body) {
    if (!(Buffer.isBuffer(chunk) || chunk instanceof Uint8Array)) throw new Error('invalid private image object');
    totalBytes += chunk.byteLength;
    if (totalBytes > maxBytes) {
      body.destroy?.();
      throw new Error('invalid private image object');
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, totalBytes);
}

export function createS3PendingImageStore(env = process.env, { send, get, remove, list, head, signUrl, checkBucket, metadataFetch, requestHandler } = {}) {
  const endpoint = env.FAM_RU_S3_ENDPOINT;
  const bucket = env.FAM_RU_S3_BUCKET;
  const accessKeyId = env.FAM_RU_S3_ACCESS_KEY_ID;
  const secretAccessKey = env.FAM_RU_S3_SECRET_ACCESS_KEY;
  const region = env.FAM_RU_S3_REGION || 'ru-central1';
  const metadataMode = env.FAM_RU_S3_YANDEX_METADATA || '0';
  if (!['0','1'].includes(metadataMode) || (metadataMode === '1' && (accessKeyId || secretAccessKey)))
    throw new Error('Invalid private image storage credentials');
  if (!endpoint || !bucket || (metadataMode !== '1' && (!accessKeyId || !secretAccessKey)))
    throw new Error('Private image storage is not configured');
  const parsed = new URL(endpoint);
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('Invalid S3 endpoint');
  if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) throw new Error('S3 endpoint must use HTTPS');
  const client = metadataMode === '1'
    ? createYandexBearerS3Client({ endpoint, region, metadataFetch, requestHandler })
    : new S3Client({ endpoint: parsed.origin, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } });
  const getObject = get || ((input) => client.send(new GetObjectCommand(input)));
  const deleteObject = remove || ((input) => client.send(new DeleteObjectCommand(input)));
  const listObjects = list || ((input) => client.send(new ListObjectsV2Command(input)));
  const headObject = head || ((input) => client.send(new HeadObjectCommand(input)));
  const signGetObject = signUrl || ((input, expiresIn) => getSignedUrl(client, new GetObjectCommand(input), { expiresIn }));
  const putObject = async input => {
    try {
      await (send || ((value) => client.send(new PutObjectCommand(value))))(input);
      return { created: true };
    } catch (error) {
      const preconditionFailed = error?.name === 'PreconditionFailed' || error?.Code === 'PreconditionFailed'
        || error?.code === 'PreconditionFailed' || error?.$metadata?.httpStatusCode === 412;
      if (input.IfNoneMatch !== '*' || !preconditionFailed) throw error;
      const existing = await getObject({ Bucket: bucket, Key: input.Key });
      if (existing?.ContentType !== 'image/webp' || !Number.isSafeInteger(Number(existing.ContentLength))
          || Number(existing.ContentLength) !== input.Body?.length || Number(existing.ContentLength) > MAX_IMAGE_OBJECT_BYTES) {
        throw new Error('idempotent image key contains an incompatible object');
      }
      const existingBytes = await readBoundedBody(existing.Body, MAX_IMAGE_OBJECT_BYTES);
      if (sha256(existingBytes) !== sha256(input.Body)) throw new Error('idempotent image key contains different bytes');
      return { created: false };
    }
  };
  const putArchivedEventImage = async image => {
    const keys = ['source_key', 'owner_id', 'target_key', 'content_type', 'size', 'sha256', 'bytes'];
    if (!image || typeof image !== 'object' || Array.isArray(image)
        || Object.keys(image).length !== keys.length || keys.some(key => !Object.hasOwn(image, key))
        || !UUID.test(image.owner_id || '') || !Buffer.isBuffer(image.bytes)
        || image.bytes.length < 1 || image.bytes.length > MAX_ARCHIVED_EVENT_IMAGE_BYTES
        || image.size !== image.bytes.length || !/^[a-f0-9]{64}$/.test(image.sha256 || '')
        || sha256(image.bytes) !== image.sha256) throw new TypeError('invalid archived event image');
    if (typeof image.source_key !== 'string' || image.source_key.length > 1024 || image.source_key.includes('\\')
        || /[%?#\u0000-\u001f\u007f]/u.test(image.source_key)) throw new TypeError('invalid archived event image source key');
    const parts = image.source_key.split('/');
    if (parts.length < 2 || parts.length > 12 || parts[0].toLowerCase() !== image.owner_id.toLowerCase()
        || parts.slice(1).some(part => !part || part === '.' || part === '..' || part.length > 160 || part.normalize('NFC') !== part)) {
      throw new TypeError('archived event image owner mismatch');
    }
    let metadata;
    try { metadata = await sharp(image.bytes, { limitInputPixels: 20_000_000, failOn: 'error' }).metadata(); }
    catch { throw new TypeError('invalid archived event image bytes'); }
    const format = ARCHIVE_FORMATS[metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format];
    if (!format || !Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height)
        || metadata.width < 1 || metadata.height < 1 || metadata.width * metadata.height > 20_000_000
        || image.content_type !== format[0]) throw new TypeError('invalid archived event image format');
    const expectedKey = `legacy-event-images/${image.owner_id.toLowerCase()}/${sha256(image.source_key).slice(0, 20)}-${image.sha256}.${format[1]}`;
    if (image.target_key !== expectedKey) throw new TypeError('invalid archived event image target key');
    const input = { Bucket: bucket, Key: expectedKey, Body: Buffer.from(image.bytes), ContentType: format[0],
      ServerSideEncryption: 'AES256', IfNoneMatch: '*' };
    let created = true;
    try {
      await (send || ((value) => client.send(new PutObjectCommand(value))))(input);
    } catch (error) {
      const preconditionFailed = error?.name === 'PreconditionFailed' || error?.Code === 'PreconditionFailed'
        || error?.code === 'PreconditionFailed' || error?.$metadata?.httpStatusCode === 412;
      if (!preconditionFailed) throw error;
      created = false;
    }
    // Verify newly written objects as well as conditional-write retries. A failed
    // readback leaves the object untouched; a later retry verifies it again.
    const existing = await getObject({ Bucket: bucket, Key: expectedKey });
    if (existing?.ContentType !== format[0] || !Number.isSafeInteger(Number(existing.ContentLength))
        || Number(existing.ContentLength) !== image.bytes.length
        || sha256(await readBoundedBody(existing.Body, MAX_ARCHIVED_EVENT_IMAGE_BYTES)) !== image.sha256) {
      throw new Error('archived event image key contains different or invalid bytes');
    }
    return { target_key: expectedKey, owner_id: image.owner_id.toLowerCase(), sha256: image.sha256, created };
  };
  const listArchivedEventImageIds = async ownerId => {
    if (typeof ownerId !== 'string' || !UUID.test(ownerId)) throw new TypeError('invalid archived image owner');
    const normalizedOwner = ownerId.toLowerCase();
    const prefix = `legacy-event-images/${normalizedOwner}/`;
    const keyPattern = new RegExp(`^legacy-event-images/${normalizedOwner}/([a-f0-9]{20}-[a-f0-9]{64}\\.(?:jpg|png|webp|gif|avif))$`, 'i');
    const ids = [];
    let continuationToken;
    for (let page = 0; page < 100; page++) {
      const result = await listObjects({ Bucket: bucket, Prefix: prefix, ContinuationToken: continuationToken, MaxKeys: 1000 });
      if (!result || typeof result.IsTruncated !== 'boolean' || (result.Contents !== undefined && !Array.isArray(result.Contents))) {
        throw new Error('incomplete archived event image inventory');
      }
      for (const item of result.Contents || []) {
        if (typeof item.Key !== 'string') throw new Error('invalid archived event image key');
        const match = item.Key.match(keyPattern);
        if (!match) throw new Error('unexpected archived event image key');
        ids.push(match[1]);
        if (ids.length > 100_000) throw new Error('archived event image inventory exceeds safe limit');
      }
      if (!result.IsTruncated) return ids.sort();
      if (typeof result.NextContinuationToken !== 'string' || !result.NextContinuationToken
          || result.NextContinuationToken === continuationToken) throw new Error('incomplete archived event image inventory');
      continuationToken = result.NextContinuationToken;
    }
    throw new Error('archived event image inventory exceeds safe pagination limit');
  };
  const createArchivedEventImageUrl = async (ownerId, id) => {
    if (metadataMode === '1') throw new Error('presigned_urls_unavailable');
    if (typeof ownerId !== 'string' || !UUID.test(ownerId) || typeof id !== 'string' || !ARCHIVE_ID.test(id)) {
      throw new TypeError('invalid archived event image reference');
    }
    const normalizedOwner = ownerId.toLowerCase();
    const normalizedId = id.toLowerCase();
    const format = Object.values(ARCHIVE_FORMATS).find(([, extension]) => normalizedId.endsWith(`.${extension}`));
    if (!format) throw new TypeError('invalid archived event image type');
    const key = `legacy-event-images/${normalizedOwner}/${normalizedId}`;
    const metadata = await headObject({ Bucket: bucket, Key: key });
    if (metadata?.ContentType !== format[0] || !Number.isSafeInteger(Number(metadata.ContentLength))
        || Number(metadata.ContentLength) < 1 || Number(metadata.ContentLength) > MAX_ARCHIVED_EVENT_IMAGE_BYTES) {
      throw new Error('invalid archived event image metadata');
    }
    return signGetObject({ Bucket: bucket, Key: key, ResponseCacheControl: 'private, no-store',
      ResponseContentDisposition: 'inline' }, 60);
  };
  // Internal backup reader. The caller must supply a verified owner and archive ID.
  const getArchivedEventImage = async (ownerId, id) => {
    if (typeof ownerId !== 'string' || !UUID.test(ownerId) || typeof id !== 'string' || !ARCHIVE_ID.test(id))
      throw new TypeError('invalid archived event image reference');
    const match = ARCHIVE_ID.exec(id.toLowerCase());
    const format = Object.values(ARCHIVE_FORMATS).find(([, ext]) => ext === match[3]);
    const key = `legacy-event-images/${ownerId.toLowerCase()}/${id.toLowerCase()}`;
    let result;
    try { result = await getObject({ Bucket: bucket, Key: key }); }
    catch (error) {
      if (error?.$metadata?.httpStatusCode === 404 || ['NoSuchKey','NotFound'].includes(error?.name)) return null;
      throw error;
    }
    const size = Number(result.ContentLength);
    if (!format || result.ContentType !== format[0] || !Number.isSafeInteger(size) || size < 1
      || size > MAX_ARCHIVED_EVENT_IMAGE_BYTES) throw new Error('invalid archived event image object');
    const bytes = await readBoundedBody(result.Body, MAX_ARCHIVED_EVENT_IMAGE_BYTES);
    if (bytes.length !== size || sha256(bytes) !== match[2]) throw new Error('invalid archived event image bytes');
    return bytes;
  };
  const store = createPendingImageStore({ sharp, bucket, putObject });
  const putVerifiedPrivateImage = async ({ key, bytes, sha256: expected } = {}) => {
    const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
    if (typeof key !== 'string' || !new RegExp(`^pending/${uuid}/${uuid}\\.webp$`, 'i').test(key)
        || !Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > MAX_IMAGE_OBJECT_BYTES
        || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected) || sha256(bytes) !== expected) {
      throw new TypeError('invalid verified private image');
    }
    // Restoration preserves the original WebP bytes. Decode before writing so
    // a matching digest alone cannot admit a corrupt or oversized image.
    try {
      const image = sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'error' });
      const metadata = await image.metadata();
      if (metadata.format !== 'webp' || !Number.isSafeInteger(metadata.width)
          || !Number.isSafeInteger(metadata.height) || metadata.width < 1 || metadata.height < 1
          || metadata.width * metadata.height > 20_000_000 || (metadata.pages ?? 1) !== 1) throw Error();
      await image.raw().toBuffer();
    } catch { throw new TypeError('invalid verified private image content'); }
    const result = await putObject({ Bucket: bucket, Key: key, Body: Buffer.from(bytes),
      ContentType: 'image/webp', ServerSideEncryption: 'AES256', IfNoneMatch: '*' });
    // A successful PUT alone cannot establish that the restored object is
    // readable and intact. Leave it untouched on failure for a safe retry.
    const restored = await getObject({ Bucket: bucket, Key: key });
    if (restored?.ContentType !== 'image/webp' || Number(restored.ContentLength) !== bytes.length)
      throw new Error('restored private image metadata mismatch');
    const restoredBytes = await readBoundedBody(restored.Body, bytes.length);
    if (restoredBytes.length !== bytes.length || sha256(restoredBytes) !== expected)
      throw new Error('restored private image checksum mismatch');
    return result.created;
  };
  return Object.freeze({
    ...store,
    archiveViaAuthenticatedProxy: metadataMode === '1',
    putVerifiedPrivateImage,
    // A read-only authenticated bucket check. It does not prove write access
    // or that the bucket policy is private.
    async checkAvailability() {
      try {
        if (checkBucket) await checkBucket({ Bucket: bucket });
        else await client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: AbortSignal.timeout(3000) });
        return true;
      } catch { return false; }
    },
    putArchivedEventImage,
    getArchivedEventImage,
    listArchivedEventImageIds,
    createArchivedEventImageUrl,
    async get(key) {
      const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
      if (typeof key !== 'string' || !new RegExp(`^pending/${uuid}/${uuid}\\.webp$`, 'i').test(key)) throw new TypeError('invalid private image key');
      const result = await getObject({ Bucket: bucket, Key: key });
      if (result.ContentType !== 'image/webp' || !Number.isSafeInteger(Number(result.ContentLength)) || Number(result.ContentLength) < 1 || Number(result.ContentLength) > MAX_IMAGE_OBJECT_BYTES) throw new Error('invalid private image object');
      const expectedLength = Number(result.ContentLength);
      const bytes = await readBoundedBody(result.Body, expectedLength);
      if (bytes.length !== expectedLength) throw new Error('invalid private image object');
      return bytes;
    },
    async delete(key, ownerId) {
      // Archive deletion is reserved for an explicitly scoped account deletion.
      if (!isPrivateAccountMediaKey(key, ownerId)
          || (key.toLowerCase().startsWith('legacy-event-images/') && typeof ownerId !== 'string')) {
        throw new TypeError('invalid private image key');
      }
      await deleteObject({ Bucket: bucket, Key: key });
      return true;
    },
    async listUserObjects(userId) {
      const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
      if (typeof userId !== 'string' || !new RegExp(`^${uuid}$`, 'i').test(userId)) throw new TypeError('invalid image owner');
      const prefix = `pending/${userId}/`;
      const keyPattern = new RegExp(`^pending/${userId}/${uuid}\\.webp$`, 'i');
      const keys = [];
      let continuationToken;
      for (let page = 0; page < 100; page++) {
        const result = await listObjects({ Bucket: bucket, Prefix: prefix, ContinuationToken: continuationToken, MaxKeys: 1000 });
        if (!result || typeof result !== 'object' || typeof result.IsTruncated !== 'boolean'
            || (result.Contents !== undefined && !Array.isArray(result.Contents))) {
          throw new Error('incomplete account image inventory');
        }
        for (const item of result.Contents || []) {
          if (typeof item.Key !== 'string' || !keyPattern.test(item.Key)) throw new Error('unexpected account image object');
          keys.push(item.Key);
          if (keys.length > 100_000) throw new Error('account image inventory exceeds safe deletion limit');
        }
        if (result.IsTruncated === false) return keys;
        if (typeof result.NextContinuationToken !== 'string' || !result.NextContinuationToken
            || result.NextContinuationToken === continuationToken) throw new Error('incomplete account image inventory');
        continuationToken = result.NextContinuationToken;
      }
      throw new Error('account image inventory exceeds safe pagination limit');
    },
    async listAccountObjects(userId, ownedKeys = []) {
      const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
      if (typeof userId !== 'string' || !new RegExp(`^${uuid}$`, 'i').test(userId)) throw new TypeError('invalid image owner');
      if (!Array.isArray(ownedKeys) || ownedKeys.length > 100_000) throw new TypeError('invalid account media inventory');
      const keyPattern = new RegExp(`^pending/${userId}/${uuid}\\.webp$`, 'i');
      const keys = new Set(await this.listUserObjects(userId));
      // Archived event photos use a separate owner-scoped prefix.
      // Fail before deleting anything if either inventory is incomplete.
      for (const id of await listArchivedEventImageIds(userId)) {
        const key = `legacy-event-images/${userId.toLowerCase()}/${id}`;
        if (!isPrivateAccountMediaKey(key, userId)) throw new Error('unexpected account media key');
        keys.add(key);
      }
      for (const key of ownedKeys) {
        if (typeof key !== 'string' || !keyPattern.test(key)) throw new Error('unexpected account media key');
        keys.add(key);
      }
      return [...keys];
    },
    close: () => client.destroy(),
  });
}
