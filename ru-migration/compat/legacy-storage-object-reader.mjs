// Server-side, read-only adapter for explicitly authorized migration runs.
// No credentials are discovered from the environment and no request is made at construction.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const uuid = new RegExp('^' + UUID + '$', 'i');
const flatListing = new RegExp('^listing_(' + UUID + ')_(' + UUID + ')\\.(?:jpe?g|png|webp)$', 'i');
const buckets = new Set(['avatars', 'avatars-pending', 'listings-images', 'listing-images',
  'listing-images-pending', 'idea-images', 'event-images']);
const types = Object.freeze({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' });
const archiveTypes = Object.freeze({ ...types, gif: 'image/gif', avif: 'image/avif' });
const MAX_BYTES = 5 * 1024 * 1024;
const failure = () => new Error('LEGACY_STORAGE_READ_FAILED');

function reference({ bucket, key, userId } = {}) {
  if (!buckets.has(bucket) || typeof userId !== 'string' || !uuid.test(userId)
      || typeof key !== 'string' || key.length > 512 || /[\\%?#\u0000-\u001f\u007f]/u.test(key)) throw failure();
  const parts = key.split('/');
  if (parts.length > 12 || parts.some(p => !p || p === '.' || p === '..' || p.length > 160 || p.normalize('NFC') !== p)) throw failure();
  const owner = bucket === 'listings-images' ? flatListing.exec(key)?.[1] : parts.length >= 2 ? parts[0] : null;
  const extension = parts.at(-1).split('.').at(-1).toLowerCase();
  const allowedTypes = bucket === 'event-images' ? archiveTypes : types;
  if (owner?.toLowerCase() !== userId.toLowerCase() || !Object.hasOwn(allowedTypes, extension)) throw failure();
  return { path: [bucket, ...parts].map(encodeURIComponent).join('/'), contentType: allowedTypes[extension],
    maxBytes: bucket === 'event-images' ? 16 * 1024 * 1024 : MAX_BYTES };
}

export function createLegacyStorageObjectReader({ sourceOrigin, apiKey, bearerToken, fetchImpl = globalThis.fetch } = {}) {
  let origin;
  try {
    const url = new URL(sourceOrigin);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw failure();
    origin = url.origin;
  } catch { throw new TypeError('INVALID_LEGACY_STORAGE_CONFIGURATION'); }
  if (typeof apiKey !== 'string' || apiKey.length < 16 || apiKey.length > 8192 || !/^[A-Za-z0-9._~-]+$/.test(apiKey)
      || typeof bearerToken !== 'string' || bearerToken.length < 16 || bearerToken.length > 8192
      || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(bearerToken) || typeof fetchImpl !== 'function')
    throw new TypeError('INVALID_LEGACY_STORAGE_CONFIGURATION');

  return async input => {
    const { path, contentType, maxBytes } = reference(input);
    try {
      const response = await fetchImpl(origin + '/storage/v1/object/authenticated/' + path, {
        method: 'GET', headers: { apikey: apiKey, authorization: 'Bearer ' + bearerToken },
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
      });
      if (!response.ok || response.redirected || !response.body
          || response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== contentType) {
        await response.body?.cancel?.().catch(() => {});
        throw failure();
      }
      const lengthHeader = response.headers.get('content-length');
      if (lengthHeader !== null && (!/^\d+$/.test(lengthHeader) || Number(lengthHeader) < 1 || Number(lengthHeader) > maxBytes)) {
        await response.body.cancel(); throw failure();
      }
      const reader = response.body.getReader(), chunks = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) { await reader.cancel(); throw failure(); }
          chunks.push(Buffer.from(value));
        }
      } finally { reader.releaseLock(); }
      if (!total || (lengthHeader !== null && total !== Number(lengthHeader))) throw failure();
      return { bytes: Buffer.concat(chunks, total), contentType };
    } catch { throw failure(); }
  };
}
