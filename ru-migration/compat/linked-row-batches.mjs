import { validateListingImportPlan } from './listing-ydb-import.mjs';
// Only independent rows can be split. Coupled plans (media, locks, occupancy,
// account links) require their own domain-specific transaction boundaries.
import { validateFavoriteImportPlan } from './favorite-ydb-import.mjs';
import { validateMessageImportPlan } from './message-ydb-import.mjs';
import { validateNotificationReadImportPlan } from './notification-read-ydb-import.mjs';

import { validateFeedbackImportPlan } from './feedback-ydb-import.mjs';
import { validateSafetyIncidentImportPlan } from './safety-incident-ydb-import.mjs';
import { validateSchoolAdminAuditImportPlan } from './school-admin-audit-ydb-import.mjs';

const validators = Object.freeze({
  feedback: validateFeedbackImportPlan,
  safety_incidents: validateSafetyIncidentImportPlan,
  school_admin_audit: validateSchoolAdminAuditImportPlan,
  favorites: validateFavoriteImportPlan,
  messages: validateMessageImportPlan,
  notification_reads: validateNotificationReadImportPlan,
});

export const supportsLinkedRowBatches = name => Object.hasOwn(validators, name);

// Importers compare existing rows exactly. A failure leaves earlier committed
// chunks intact and the caller must not checkpoint the step. On retry those
// chunks are verified by the same importer before remaining rows are written.
export async function importLinkedRowBatches(name, importer, plan, batchSize = 250) {
  const fail = code => ({ ok: false, code, live_import_authorized: false });
  if (!supportsLinkedRowBatches(name) || typeof importer?.importBatch !== 'function'
      || !Array.isArray(plan?.rows) || plan.rows.length > 10000
      || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500)
    return fail('INVALID_LINKED_ROW_BATCHES');
  // Validate the entire source plan before committing any chunk. In particular,
  // duplicates spanning chunk boundaries must never be treated as retries.
  const validated = validators[name](plan);
  if (!validated.ok) return validated;
  if (!plan.rows.length) return importer.importBatch(plan);
  let inserted = 0, unchanged = 0;
  try {
    for (let offset = 0; offset < plan.rows.length; offset += batchSize) {
      const chunk = plan.rows.slice(offset, offset + batchSize);
      const result = await importer.importBatch({ ...plan, rows: chunk });
      if (!result?.ok) return result || fail('LINKED_ROW_BATCH_UNAVAILABLE');
      if (!Number.isSafeInteger(result.inserted) || !Number.isSafeInteger(result.unchanged)
          || result.inserted < 0 || result.unchanged < 0 || result.inserted + result.unchanged !== chunk.length)
        return fail('LINKED_ROW_BATCH_COUNT_MISMATCH');
      inserted += result.inserted;
      unchanged += result.unchanged;
    }
    return { ok: true, code: 'LINKED_ROW_BATCHES_IMPORTED', inserted, unchanged, live_import_authorized: false };
  } catch { return fail('LINKED_ROW_BATCH_UNAVAILABLE'); }
}

// A listing and its media must stay in the same transaction. Validate the
// complete plan first so duplicate IDs or orphan media cannot cross chunks.
export async function importLinkedListingBatches(importer, plan, batchSize = 100) {
  const fail = code => ({ ok: false, code, live_import_authorized: false });
  if (typeof importer?.importBatch !== 'function' || !Number.isSafeInteger(batchSize)
      || batchSize < 1 || batchSize > 500) return fail('INVALID_LINKED_LISTING_BATCHES');
  const validated = validateListingImportPlan(plan);
  if (!validated.ok) return validated;
  if (!plan.listings.length) return importer.importBatch(plan);
  let inserted = 0, unchanged = 0;
  try {
    for (let offset = 0; offset < plan.listings.length; offset += batchSize) {
      const listings = plan.listings.slice(offset, offset + batchSize);
      const ids = new Set(listings.map(row => row.id));
      const chunk = { ...plan, listings };
      if (Object.hasOwn(plan, 'listing_media'))
        chunk.listing_media = plan.listing_media.filter(row => ids.has(row.listing_id));
      const result = await importer.importBatch(chunk);
      if (!result?.ok) return result || fail('LINKED_LISTING_BATCH_UNAVAILABLE');
      if (!Number.isSafeInteger(result.inserted) || !Number.isSafeInteger(result.unchanged)
          || result.inserted < 0 || result.unchanged < 0 || result.inserted + result.unchanged !== listings.length)
        return fail('LINKED_LISTING_BATCH_COUNT_MISMATCH');
      inserted += result.inserted;
      unchanged += result.unchanged;
    }
    return { ok: true, code: 'LINKED_LISTING_BATCHES_IMPORTED', inserted, unchanged, live_import_authorized: false };
  } catch { return fail('LINKED_LISTING_BATCH_UNAVAILABLE'); }
}
