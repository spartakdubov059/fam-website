import { createHash } from 'node:crypto';
import { importLegacyEventImageBatch } from './legacy-event-image-import.mjs';
import { inspectLegacyEventImage } from './legacy-event-image-migration.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const types = Object.freeze({ jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png',
  webp:'image/webp', gif:'image/gif', avif:'image/avif' });
const MAX_BYTES = 16 * 1024 * 1024, MAX_TOTAL = 128 * 1024 * 1024;
const fail = code => ({ ok:false, code, live_cutover_authorized:false });

// Reconcile the original inventory and byte hashes with the copied manifest.
export function verifyLegacyEventImageInventoryEvidence(result) {
  try {
    if (result?.ok !== true || result.code !== 'LEGACY_EVENT_IMAGE_INVENTORY_MIGRATED'
      || !Array.isArray(result.source_evidence) || !Array.isArray(result.manifest)
      || result.source_evidence.length > 10000 || result.source_object_count !== result.source_evidence.length
      || result.manifest.length !== result.source_object_count
      || hash(JSON.stringify(result.source_evidence)) !== result.source_content_digest
      || hash(JSON.stringify(result.manifest)) !== result.manifest_sha256) return false;
    const source = result.source_evidence.map(({ sha256, ...row }) => row);
    if (hash(JSON.stringify(source)) !== result.source_inventory_digest) return false;
    const byKey = new Map(result.manifest.map(row => [row.source_key, row]));
    if (byKey.size !== result.manifest.length || new Set(source.map(row => row.key)).size !== source.length) return false;
    return result.source_evidence.every(row => {
      const copy = byKey.get(row.key);
      return uuid.test(row.id ?? '') && uuid.test(row.owner_id ?? '') && row.key.split('/')[0].toLowerCase() === row.owner_id
        && /^[a-f0-9]{64}$/.test(row.sha256 ?? '') && copy?.owner_id === row.owner_id
        && copy.size === row.size && copy.content_type === row.content_type && copy.sha256 === row.sha256;
    });
  } catch { return false; }
}

// Requires a restricted, explicitly supplied PostgreSQL pool. Storage metadata is
// read only. RLS-filtered results and historical versions require separate review.
export function createPostgresLegacyEventImageInventoryReader(pool) {
  if (typeof pool?.connect !== 'function') throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({ async readSnapshot() {
    let client, begun = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); begun = true;
      const access = await client.query("SELECT row_security_active('storage.objects'::regclass) AS objects_filtered, row_security_active('storage.buckets'::regclass) AS buckets_filtered");
      if (access.rows?.length !== 1 || access.rows[0].objects_filtered !== false || access.rows[0].buckets_filtered !== false)
        throw Error('unverified visibility');
      const bucket = await client.query("SELECT id FROM storage.buckets WHERE id = 'event-images'");
      if (bucket.rows?.length !== 1 || bucket.rows[0].id !== 'event-images') throw Error('missing bucket');
      const result = await client.query("SELECT id::text AS id, name, metadata->>'size' AS size, metadata->>'mimetype' AS mime, to_jsonb(o)->>'archived_at' AS archived_at, to_jsonb(o)->>'version' AS version FROM storage.objects o WHERE bucket_id = 'event-images' ORDER BY name COLLATE \"C\", id LIMIT 10001");
      if (!Array.isArray(result.rows) || result.rows.length > 10000) throw Error('inventory limit');
      const seen = new Set(), rows = [];
      for (const row of result.rows) {
        if (!uuid.test(row.id ?? '') || typeof row.name !== 'string' || row.name.length > 1024
            || !/^[1-9]\d*$/.test(row.size ?? '') || !Number.isSafeInteger(Number(row.size))
            || Number(row.size) > MAX_BYTES || row.archived_at !== null
            || (row.version !== null && typeof row.version !== 'string') || seen.has(row.name))
          throw Error('invalid or versioned object');
        const parts = row.name.split('/'), owner = parts[0]?.toLowerCase();
        const type = types[parts.at(-1)?.split('.').at(-1)?.toLowerCase()];
        if (!uuid.test(owner ?? '') || parts.length < 2 || parts.length > 12
            || parts.some(p => !p || p === '.' || p === '..' || p.length > 160 || p.normalize('NFC') !== p)
            || /[\\%?#\u0000-\u001f\u007f]/u.test(row.name) || !type || row.mime !== type) throw Error('invalid object');
        seen.add(row.name);
        rows.push({ id:row.id, key:row.name, owner_id:owner, size:Number(row.size), content_type:type, version:row.version });
      }
      await client.query('COMMIT'); begun = false;
      return { ok:true, rows, digest:hash(JSON.stringify(rows)), live_cutover_authorized:false };
    } catch {
      if (begun) try { await client.query('ROLLBACK'); } catch {}
      return fail('EVENT_IMAGE_SOURCE_INVENTORY_UNVERIFIED');
    } finally { try { client?.release(); } catch {} }
  } });
}

// The storage API is outside PostgreSQL's snapshot. Compare bytes before any
// write, then reread against those digests in bounded batches. Retries reuse
// conditional destination writes; a failed run may have private partial copies.
export async function migrateLegacyEventImageInventory({ inventoryReader, readSourceObject, targetProfileIds,
  inspectImage = inspectLegacyEventImage, putArchivedEventImage } = {}) {
  if (typeof inventoryReader?.readSnapshot !== 'function' || typeof readSourceObject !== 'function'
      || !(targetProfileIds instanceof Set) || typeof inspectImage !== 'function'
      || typeof putArchivedEventImage !== 'function') return fail('INVALID_EVENT_IMAGE_INVENTORY_CONFIG');
  let importedCount = 0;
  try {
    const first = await inventoryReader.readSnapshot();
    if (!first?.ok || !Array.isArray(first.rows) || first.rows.length > 10000
        || first.digest !== hash(JSON.stringify(first.rows))) return fail('EVENT_IMAGE_SOURCE_INVENTORY_UNVERIFIED');
    const verified = [];
    for (const row of first.rows) {
      if (!targetProfileIds.has(row.owner_id) || !Number.isSafeInteger(row.size) || row.size < 1
          || row.size > MAX_BYTES) return fail('EVENT_IMAGE_INVENTORY_SCOPE_INVALID');
      const ref = { bucket:'event-images', key:row.key, userId:row.owner_id };
      const a = await readSourceObject(ref), b = await readSourceObject(ref);
      if (!Buffer.isBuffer(a?.bytes) || !Buffer.isBuffer(b?.bytes) || a.contentType !== row.content_type
          || b.contentType !== row.content_type || a.bytes.length !== row.size || b.bytes.length !== row.size
          || hash(a.bytes) !== hash(b.bytes)) return fail('EVENT_IMAGE_SOURCE_BYTES_CHANGED');
      const decoded = await inspectImage(a.bytes, { maxPixels:20_000_000 });
      if (!decoded || types[decoded.format === 'jpeg' ? 'jpg' : decoded.format] !== row.content_type)
        return fail('EVENT_IMAGE_SOURCE_FORMAT_MISMATCH');
      verified.push({ ...row, sha256:hash(a.bytes) });
    }
    const second = await inventoryReader.readSnapshot();
    if (!second?.ok || second.digest !== first.digest || hash(JSON.stringify(second.rows)) !== first.digest)
      return fail('EVENT_IMAGE_SOURCE_INVENTORY_CHANGED');
    const imported = [], manifest = [], batchDigests = [];
    let batch = [], batchBytes = 0;
    async function flush() {
      if (!batch.length) return true;
      const result = await importLegacyEventImageBatch(batch, { targetProfileIds, inspectImage, putArchivedEventImage,
        maxBytes:MAX_BYTES, maxTotalBytes:MAX_TOTAL });
      if (Array.isArray(result.imported)) imported.push(...result.imported);
      importedCount = imported.length;
      if (!result.ok) return false;
      manifest.push(...result.manifest);
      batchDigests.push(result.inventory_sha256);
      batch = []; batchBytes = 0;
      return true;
    }
    for (const row of verified) {
      if (batchBytes + row.size > MAX_TOTAL && !await flush())
        return { ...fail('EVENT_IMAGE_BATCH_IMPORT_FAILED'), imported_count:imported.length };
      const object = await readSourceObject({ bucket:'event-images', key:row.key, userId:row.owner_id });
      if (!Buffer.isBuffer(object?.bytes) || object.contentType !== row.content_type
          || object.bytes.length !== row.size || hash(object.bytes) !== row.sha256)
        return { ...fail('EVENT_IMAGE_SOURCE_BYTES_CHANGED'), imported_count:imported.length };
      batch.push({ key:row.key, bytes:Buffer.from(object.bytes) }); batchBytes += row.size;
    }
    if (!await flush()) return { ...fail('EVENT_IMAGE_BATCH_IMPORT_FAILED'), imported_count:imported.length };
    const final = await inventoryReader.readSnapshot();
    if (!final?.ok || final.digest !== first.digest || hash(JSON.stringify(final.rows)) !== first.digest)
      return { ...fail('EVENT_IMAGE_SOURCE_INVENTORY_CHANGED'), imported_count:imported.length };
    return { ok:true, code:'LEGACY_EVENT_IMAGE_INVENTORY_MIGRATED', imported, manifest,
      manifest_sha256:hash(JSON.stringify(manifest)),
      source_inventory_digest:first.digest, source_content_digest:hash(JSON.stringify(verified)), source_evidence:verified,
      batch_digests:batchDigests, source_object_count:first.rows.length, live_cutover_authorized:false };
  } catch { return { ...fail('EVENT_IMAGE_INVENTORY_MIGRATION_FAILED'), imported_count:importedCount }; }
}
