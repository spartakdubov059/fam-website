import { createHash, timingSafeEqual } from 'node:crypto';
import { sealSyntheticBackup, openSyntheticBackup } from './synthetic-backup-encryption.mjs';
import { prepareLinkedExportPlan } from './linked-export-plan.mjs';
import { rehearseSyntheticLinkedMigration, backupSyntheticLinkedMigration, decodeSyntheticLinkedBackup,
  SYNTHETIC_CATALOG_STEP_COUNT } from './synthetic-linked-rehearsal.mjs';

// The complete-catalog entry point never accepts caller-supplied partial plans.
// The lower-level runner remains available for isolated domain fixtures.
export async function rehearseSyntheticCatalogMigration({ batch, sql, runId, mediaStore, afterImport } = {}) {
  const prepared = prepareLinkedExportPlan(batch);
  if (!prepared.ok) return prepared;
  if (prepared.separate_exports.length !== 0)
    return { ok: false, code: 'CATALOG_EXPORTS_NOT_CONSUMED', live_cutover_authorized: false };
  return rehearseSyntheticLinkedMigration({ sql, runId, mediaStore, afterImport, plans: prepared.plans });
}

// Catalog recovery accepts only complete backups. A verified digest is required
// from separate trusted storage, as with the underlying synthetic backup format.
export async function backupSyntheticCatalogMigration(options = {}) {
  if (!Array.isArray(options.plans) || options.plans.length !== SYNTHETIC_CATALOG_STEP_COUNT)
    return { ok: false, code: 'CATALOG_BACKUP_COVERAGE_REQUIRED', live_cutover_authorized: false };
  return backupSyntheticLinkedMigration(options);
}

export async function restoreSyntheticCatalogBackup({ sql, runId, bytes, sha256, mediaStore, beforeImport, afterImport } = {}) {
  const decoded = decodeSyntheticLinkedBackup(bytes, sha256);
  if (!decoded.ok) return decoded;
  if (decoded.plans.length !== SYNTHETIC_CATALOG_STEP_COUNT)
    return { ok: false, code: 'CATALOG_BACKUP_COVERAGE_REQUIRED', live_cutover_authorized: false };
  return rehearseSyntheticLinkedMigration({ sql, runId, mediaStore, beforeImport, afterImport, plans: decoded.plans });
}

// Keys and ciphertext digests must be stored separately by the operator.
export async function sealSyntheticCatalogBackup({ key, ...options } = {}) {
  const backup = await backupSyntheticCatalogMigration(options);
  if (!backup.ok) return backup;
  const sealed = sealSyntheticBackup(backup.bytes, key, 'records');
  if (!sealed.ok) return sealed;
  return { ...sealed, sha256: createHash('sha256').update(sealed.bytes).digest('hex') };
}

export async function openSyntheticCatalogBackup({ bytes, sha256, key, ...options } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 8 * 1024 * 1024 + 128
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
    return { ok: false, code: 'INVALID_CATALOG_ENVELOPE', live_cutover_authorized: false };
  const digest = createHash('sha256').update(bytes).digest();
  if (!timingSafeEqual(digest, Buffer.from(sha256, 'hex')))
    return { ok: false, code: 'CATALOG_ENVELOPE_DIGEST_MISMATCH', live_cutover_authorized: false };
  const opened = openSyntheticBackup(bytes, key, 'records');
  if (!opened.ok) return opened;
  const plaintextDigest = createHash('sha256').update(opened.bytes).digest('hex');
  return restoreSyntheticCatalogBackup({ ...options, bytes: opened.bytes, sha256: plaintextDigest });
}
