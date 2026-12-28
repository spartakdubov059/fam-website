import { createHash } from 'node:crypto';

// Database snapshots do not pin object storage. Read the same owner-scoped
// object twice before staging, retaining an independent copy of the first read.
export async function readStableLegacyImage(readSourceObject, reference, { maxBytes = 16 * 1024 * 1024 } = {}) {
  if (typeof readSourceObject !== 'function' || !Number.isSafeInteger(maxBytes)
      || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) throw Error('INVALID_LEGACY_IMAGE_READ');
  const snapshot = object => {
    if (!object || Object.keys(object).length !== 2 || !Object.hasOwn(object, 'bytes')
        || !Object.hasOwn(object, 'contentType') || !Buffer.isBuffer(object.bytes)
        || object.bytes.length < 1 || object.bytes.length > maxBytes
        || typeof object.contentType !== 'string') throw Error('INVALID_LEGACY_IMAGE_READ');
    return { bytes: Buffer.from(object.bytes), contentType: object.contentType };
  };
  const first = snapshot(await readSourceObject(reference));
  const second = snapshot(await readSourceObject(reference));
  const digest = bytes => createHash('sha256').update(bytes).digest();
  if (first.contentType !== second.contentType || first.bytes.length !== second.bytes.length
      || !digest(first.bytes).equals(digest(second.bytes))) throw Error('LEGACY_IMAGE_CHANGED_DURING_READ');
  return first;
}
