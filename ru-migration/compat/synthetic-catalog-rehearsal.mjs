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

export async function restoreSyntheticCatalogBackup({ sql, runId, bytes, sha256, mediaStore, afterImport } = {}) {
  const decoded = decodeSyntheticLinkedBackup(bytes, sha256);
  if (!decoded.ok) return decoded;
  if (decoded.plans.length !== SYNTHETIC_CATALOG_STEP_COUNT)
    return { ok: false, code: 'CATALOG_BACKUP_COVERAGE_REQUIRED', live_cutover_authorized: false };
  return rehearseSyntheticLinkedMigration({ sql, runId, mediaStore, afterImport, plans: decoded.plans });
}
