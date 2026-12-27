import { mapLegacyEventImageBatch } from './legacy-event-image-migration.mjs';

/**
 * Prevalidates a complete source inventory before writing any file, then writes in stable order.
 * Replaying the same batch is safe only when the storage writer enforces conditional writes and
 * verifies the existing bytes; createS3PendingImageStore.putArchivedEventImage does so.
 */
export async function importLegacyEventImageBatch(objects, options = {}) {
  const { putArchivedEventImage, ...mappingOptions } = options;
  const plan = await mapLegacyEventImageBatch(objects, mappingOptions);
  if (!plan.ok) return plan;
  if (typeof putArchivedEventImage !== 'function') {
    return { ok: false, code: 'EVENT_IMAGE_PRIVATE_WRITER_REQUIRED', live_cutover_authorized: false };
  }

  const imported = [];
  for (let index = 0; index < plan.images.length; index++) {
    const image = plan.images[index];
    let result;
    try { result = await putArchivedEventImage(image); }
    catch {
      return { ok: false, code: 'EVENT_IMAGE_IMPORT_INTERRUPTED', inventory_sha256: plan.inventory_sha256,
        imported, next_index: index, live_cutover_authorized: false };
    }
    if (!result || result.target_key !== image.target_key || result.owner_id !== image.owner_id
        || result.sha256 !== image.sha256 || typeof result.created !== 'boolean') {
      return { ok: false, code: 'EVENT_IMAGE_IMPORT_RECEIPT_MISMATCH', inventory_sha256: plan.inventory_sha256,
        imported, next_index: index, live_cutover_authorized: false };
    }
    imported.push({ target_key: image.target_key, owner_id: image.owner_id, sha256: image.sha256, created: result.created });
  }
  const manifest = plan.images.map(({ source_key, owner_id, target_key, content_type, size, sha256 }) =>
    ({ source_key, owner_id, target_key, content_type, size, sha256 }));
  return { ok: true, code: 'LEGACY_EVENT_IMAGE_IMPORT_PASS', inventory_sha256: plan.inventory_sha256,
    imported, manifest, live_cutover_authorized: false };
}
