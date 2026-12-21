import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { LEGACY_EVENT_SOURCE_FIELDS, legacyEventSourceSnapshotDigest } from './legacy-event-migration.mjs';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 10_000;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const AAD = Buffer.from('fam-ru-legacy-event-archive-v2', 'utf8');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = code => Object.freeze({ ok: false, code, live_import_authorized: false });
const exact = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

/** Synthetic-only AES-256-GCM envelope; caller supplies a managed 32-byte key. */
export function encodeLegacyEventSnapshot(snapshot, encryptionKey) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== KEY_BYTES) return fail('LEGACY_EVENT_ARCHIVE_KEY_REQUIRED');
  if (!exact(snapshot, ['rows', 'source_digest']) || !Array.isArray(snapshot.rows) || snapshot.rows.length > MAX_ROWS
      || snapshot.rows.some(row => !exact(row, LEGACY_EVENT_SOURCE_FIELDS))) return fail('INVALID_LEGACY_EVENT_SNAPSHOT');
  const inventoryDigest = legacyEventSourceSnapshotDigest(snapshot.rows);
  if (!inventoryDigest || snapshot.source_digest !== inventoryDigest) return fail('INVALID_LEGACY_EVENT_SNAPSHOT');
  let plaintext;
  try { plaintext = Buffer.from(JSON.stringify({ rows: snapshot.rows, source_digest: snapshot.source_digest }), 'utf8'); }
  catch { return fail('INVALID_LEGACY_EVENT_SNAPSHOT'); }
  if (plaintext.length > MAX_BYTES) { plaintext.fill(0); return fail('LEGACY_EVENT_SNAPSHOT_TOO_LARGE'); }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  cipher.setAAD(AAD);
  let ciphertext;
  try { ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]); }
  finally { plaintext.fill(0); }
  const bytes = Buffer.from(JSON.stringify({ version: 2, algorithm: 'aes-256-gcm', iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') }), 'utf8');
  if (bytes.length > MAX_BYTES) return fail('LEGACY_EVENT_SNAPSHOT_TOO_LARGE');
  return Object.freeze({ ok: true, bytes, sha256: sha256(bytes), row_count: snapshot.rows.length, live_import_authorized: false });
}

/** Validates archive integrity and the embedded row inventory before returning data. */
export function decodeLegacyEventSnapshot(bytes, expectedSha256, encryptionKey) {
  if (!Buffer.isBuffer(encryptionKey) || encryptionKey.length !== KEY_BYTES) return fail('LEGACY_EVENT_ARCHIVE_KEY_REQUIRED');
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_BYTES
      || typeof expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(expectedSha256)) return fail('INVALID_LEGACY_EVENT_ARCHIVE_INPUT');
  const actual = Buffer.from(sha256(bytes), 'hex');
  const expected = Buffer.from(expectedSha256, 'hex');
  if (!timingSafeEqual(actual, expected)) return fail('LEGACY_EVENT_ARCHIVE_DIGEST_MISMATCH');
  try {
    const archive = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!exact(archive, ['version', 'algorithm', 'iv', 'tag', 'ciphertext']) || archive.version !== 2
        || archive.algorithm !== 'aes-256-gcm' || typeof archive.iv !== 'string' || typeof archive.tag !== 'string'
        || typeof archive.ciphertext !== 'string') return fail('INVALID_LEGACY_EVENT_ARCHIVE');
    const iv = Buffer.from(archive.iv, 'base64'), tag = Buffer.from(archive.tag, 'base64');
    const ciphertext = Buffer.from(archive.ciphertext, 'base64');
    if (iv.length !== IV_BYTES || iv.toString('base64') !== archive.iv || tag.length !== TAG_BYTES
        || tag.toString('base64') !== archive.tag || ciphertext.toString('base64') !== archive.ciphertext
        || ciphertext.length > MAX_BYTES) return fail('INVALID_LEGACY_EVENT_ARCHIVE');
    let plaintext;
    try {
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, iv);
      decipher.setAAD(AAD); decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch { return fail('LEGACY_EVENT_ARCHIVE_AUTHENTICATION_FAILED'); }
    if (plaintext.length > MAX_BYTES) return fail('INVALID_LEGACY_EVENT_ARCHIVE');
    let payload;
    try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)); }
    finally { plaintext.fill(0); }
    if (!exact(payload, ['rows', 'source_digest']) || !Array.isArray(payload.rows) || payload.rows.length > MAX_ROWS
        || payload.rows.some(row => !exact(row, LEGACY_EVENT_SOURCE_FIELDS))
        || payload.source_digest !== legacyEventSourceSnapshotDigest(payload.rows)) return fail('INVALID_LEGACY_EVENT_ARCHIVE');
    return Object.freeze({ ok: true, rows: Object.freeze(payload.rows.map(row => Object.freeze({ ...row }))),
      source_digest: payload.source_digest, archive_sha256: expectedSha256, live_import_authorized: false });
  } catch { return fail('INVALID_LEGACY_EVENT_ARCHIVE'); }
}
