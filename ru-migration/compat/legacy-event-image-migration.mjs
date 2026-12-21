import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_OBJECT_BYTES = 16 * 1024 * 1024;
const MAX_BATCH_BYTES = 128 * 1024 * 1024;
const FORMAT = Object.freeze({ jpeg: ['image/jpeg', 'jpg'], png: ['image/png', 'png'], webp: ['image/webp', 'webp'], gif: ['image/gif', 'gif'], avif: ['image/avif', 'avif'] });
const sha256 = value => createHash('sha256').update(value).digest('hex');
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

// Decode bounded image data before accepting it. Sharp reports AVIF as HEIF
// with AV1 compression; other HEIF files are outside the archive format list.
export async function inspectLegacyEventImage(bytes, { maxPixels = 20_000_000 } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_OBJECT_BYTES
      || !Number.isSafeInteger(maxPixels) || maxPixels < 1 || maxPixels > 20_000_000) throw Error('invalid image');
  const { default:sharp } = await import('sharp');
  const image = sharp(bytes, { limitInputPixels:maxPixels, failOn:'error', animated:true });
  const metadata = await image.metadata();
  const format = metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format;
  if (!Object.hasOwn(FORMAT, format) || !Number.isSafeInteger(metadata.width) || !Number.isSafeInteger(metadata.height)
      || metadata.width < 1 || metadata.height < 1 || metadata.width * metadata.height > maxPixels) throw Error('invalid image');
  await image.raw().toBuffer();
  return { format, width:metadata.width, height:metadata.height };
}

function parseOwner(sourceKey) {
  if (typeof sourceKey !== 'string' || sourceKey.length > 1024 || sourceKey.includes('\\') || /[%?#\u0000-\u001f\u007f]/u.test(sourceKey)) return null;
  const parts = sourceKey.split('/');
  if (parts.length < 2 || parts.length > 12 || !UUID.test(parts[0])) return null;
  if (parts.slice(1).some(part => !part || part === '.' || part === '..' || part.length > 160 || part.normalize('NFC') !== part)) return null;
  return parts[0].toLowerCase();
}

/**
 * Maps the source's owner-folder-only event-image archive into a private RU object prefix.
 * The caller must pass a bounded raster inspector (for example pinned Sharp), a profile set
 * produced by the separately verified account-link process, and an operator-set byte limit.
 * This planner never reads a source bucket, writes storage, or authorizes a live cutover.
 */
export async function mapLegacyEventImageBatch(objects, {
  targetProfileIds,
  inspectImage,
  maxBytes,
  maxTotalBytes,
  maxPixels = 20_000_000,
} = {}) {
  const fail = code => ({ ok: false, code, live_cutover_authorized: false });
  if (!Array.isArray(objects) || objects.length > 10_000 || !(targetProfileIds instanceof Set)
      || typeof inspectImage !== 'function' || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_OBJECT_BYTES
      || !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 || maxTotalBytes > MAX_BATCH_BYTES
      || !Number.isSafeInteger(maxPixels) || maxPixels < 1) return fail('INVALID_EVENT_IMAGE_MIGRATION_INPUT');

  const seen = new Set();
  const mapped = [];
  let totalBytes = 0;
  for (const object of objects) {
    if (!exact(object, ['key', 'bytes']) || !Buffer.isBuffer(object.bytes) || object.bytes.length < 1 || object.bytes.length > maxBytes) {
      return fail('INVALID_EVENT_IMAGE_OBJECT');
    }
    const ownerId = parseOwner(object.key);
    if (!ownerId) return fail('INVALID_EVENT_IMAGE_OWNER_KEY');
    if (!targetProfileIds.has(ownerId)) return fail('EVENT_IMAGE_OWNER_PROFILE_UNVERIFIED');
    if (seen.has(object.key)) return fail('DUPLICATE_EVENT_IMAGE_SOURCE_KEY');
    totalBytes += object.bytes.length;
    if (totalBytes > maxTotalBytes) return fail('EVENT_IMAGE_BATCH_TOO_LARGE');

    let image;
    try { image = await inspectImage(Buffer.from(object.bytes), { maxPixels }); }
    catch { return fail('EVENT_IMAGE_DECODE_FAILED'); }
    if (!exact(image, ['format', 'width', 'height']) || !Object.hasOwn(FORMAT, image.format)
        || !Number.isSafeInteger(image.width) || image.width < 1
        || !Number.isSafeInteger(image.height) || image.height < 1
        || image.width * image.height > maxPixels) return fail('EVENT_IMAGE_FORMAT_OR_DIMENSIONS_INVALID');

    const digest = sha256(object.bytes);
    const keyDigest = sha256(object.key).slice(0, 20);
    const [contentType, extension] = FORMAT[image.format];
    const targetKey = `legacy-event-images/${ownerId}/${keyDigest}-${digest}.${extension}`;
    seen.add(object.key);
    mapped.push({ source_key: object.key, owner_id: ownerId, target_key: targetKey,
      content_type: contentType, size: object.bytes.length, sha256: digest, bytes: Buffer.from(object.bytes) });
  }

  mapped.sort((a, b) => a.source_key < b.source_key ? -1 : a.source_key > b.source_key ? 1 : 0);
  const inventory = mapped.map(({ source_key, owner_id, target_key, content_type, size, sha256: digest }) =>
    ({ source_key, owner_id, target_key, content_type, size, sha256: digest }));
  return {
    ok: true,
    code: 'LEGACY_EVENT_IMAGE_MAPPING_PASS',
    images: mapped,
    inventory_sha256: sha256(JSON.stringify(inventory)),
    live_cutover_authorized: false,
  };
}
