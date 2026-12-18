import { prepareLinkedExportPlan } from './linked-export-plan.mjs';
import { rehearseSyntheticLinkedMigration } from './synthetic-linked-rehearsal.mjs';

// The complete-catalog entry point never accepts caller-supplied partial plans.
// The lower-level runner remains available for isolated domain fixtures.
export async function rehearseSyntheticCatalogMigration({ batch, sql, runId, mediaStore, afterImport } = {}) {
  const prepared = prepareLinkedExportPlan(batch);
  if (!prepared.ok) return prepared;
  if (prepared.separate_exports.length !== 0)
    return { ok: false, code: 'CATALOG_EXPORTS_NOT_CONSUMED', live_cutover_authorized: false };
  return rehearseSyntheticLinkedMigration({ sql, runId, mediaStore, afterImport, plans: prepared.plans });
}
