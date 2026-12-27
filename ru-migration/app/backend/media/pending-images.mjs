import { createHash, randomUUID } from 'node:crypto';

const MIME_TO_FORMAT = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const digest = value => createHash('sha256').update(value).digest('hex');

function deterministicImageId(key) {
  return `${key.slice(0, 8)}-${key.slice(8, 12)}-4${key.slice(13, 16)}-8${key.slice(17, 20)}-${key.slice(20, 32)}`;
}

// Inject the pinned Sharp factory and an S3-compatible PutObject function.
// Bucket policy must remain private; object keys are always server generated.
export function createPendingImageStore({ sharp, putObject, bucket, maxBytes = 5 * 1024 * 1024,
  maxOutputBytes = MAX_OUTPUT_BYTES, maxPixels = 20_000_000 }) {
  if (typeof sharp !== 'function' || typeof putObject !== 'function' || typeof bucket !== 'string' || !bucket) {
    throw new TypeError('image storage dependencies are required');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxOutputBytes)
      || maxOutputBytes < 1 || !Number.isSafeInteger(maxPixels) || maxPixels < 1) {
    throw new TypeError('image processing limits must be positive safe integers');
  }
  return {
    async put({ userId, bytes, contentType, maxBytes: requestedMaxBytes, idempotencyKey, sourceSha256, beforeWrite }) {
      const byteLimit = requestedMaxBytes == null ? maxBytes : Math.min(maxBytes, requestedMaxBytes);
      if (!Number.isSafeInteger(byteLimit) || byteLimit < 1) throw new TypeError('invalid image size limit');
      const outputLimit = Math.min(byteLimit, maxOutputBytes);
      if (typeof userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(userId)) throw new TypeError('invalid user id');
      if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > byteLimit) throw new TypeError('invalid image size');
      if (!MIME_TO_FORMAT.has(String(contentType).toLowerCase())) throw new TypeError('unsupported image type');
      if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !/^[a-f0-9]{32}$/.test(idempotencyKey))) throw new TypeError('invalid image idempotency key');
      const actualSourceSha256 = digest(bytes);
      if (sourceSha256 !== undefined && (typeof sourceSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sourceSha256)
          || sourceSha256 !== actualSourceSha256)) throw new TypeError('invalid source image digest');
      let webp;
      try {
        const metadata = await sharp(bytes, { limitInputPixels: maxPixels, failOn: 'error' }).metadata();
        const actualContentType = `image/${metadata.format === 'jpg' ? 'jpeg' : metadata.format}`;
        if (!MIME_TO_FORMAT.has(actualContentType) || actualContentType !== String(contentType).split(';', 1)[0].trim().toLowerCase()) {
          throw new Error('image content type does not match its format');
        }
        for (const { dimensions, quality } of [
          { dimensions: 1600, quality: 78 }, { dimensions: 1600, quality: 68 },
          { dimensions: 1400, quality: 58 }, { dimensions: 1200, quality: 48 }, { dimensions: 1000, quality: 42 },
        ]) {
          webp = await sharp(bytes, { limitInputPixels: maxPixels, failOn: 'error' })
            .rotate().resize({ width: dimensions, height: dimensions, fit: 'inside', withoutEnlargement: true })
            .webp({ quality }).toBuffer();
          if (Buffer.isBuffer(webp) && webp.length > 0 && webp.length <= outputLimit) break;
        }
      } catch {
        const error = new TypeError('invalid image content');
        error.code = 'invalid_image';
        throw error;
      }
      if (!Buffer.isBuffer(webp) || webp.length < 1) throw new TypeError('invalid converted image size');
      if (webp.length > outputLimit) {
        const error = new TypeError('converted image exceeds size limit');
        error.code = 'image_too_large';
        throw error;
      }
      const objectId = idempotencyKey ? deterministicImageId(idempotencyKey) : randomUUID();
      const key = `pending/${userId}/${objectId}.webp`;
      if (beforeWrite !== undefined && typeof beforeWrite !== 'function') throw new TypeError('invalid beforeWrite');
      // Persist the cleanup record before sending any bytes to object storage.
      // A lost storage response can then be recovered by the pending sweeper.
      if (beforeWrite) await beforeWrite(key);
      const write = await putObject({ Bucket: bucket, Key: key, Body: webp, ContentType: 'image/webp',
        ServerSideEncryption: 'AES256', ...(idempotencyKey ? { IfNoneMatch: '*' } : {}) });
      return { key, contentType: 'image/webp', bytes: webp.length, sha256: digest(webp),
        sourceSha256: actualSourceSha256, created: write?.created !== false };
    },
  };
}
