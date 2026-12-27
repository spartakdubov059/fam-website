import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createPostgresLegacyEventImageInventoryReader, migrateLegacyEventImageInventory,
  verifyLegacyEventImageInventoryEvidence } from './legacy-event-image-inventory.mjs';

const owner = '11111111-1111-4111-8111-111111111111';
const hash = value => createHash('sha256').update(value).digest('hex');
const row = { id:randomUUID(), name:owner+'/event/photo.png', size:'10', mime:'image/png', archived_at:null, version:null };
function database(rows, filtered = false) {
  const statements = [];
  return { statements, async connect() { return {
    async query(sql) {
      statements.push(sql);
      if (sql.includes('row_security_active')) return { rows:[{ objects_filtered:filtered, buckets_filtered:false }] };
      if (sql.includes('FROM storage.buckets')) return { rows:[{ id:'event-images' }] };
      if (sql.includes('FROM storage.objects')) return { rows };
      return { rows:[] };
    }, release() {},
  }; } };
}
test('requires complete visible metadata and rejects duplicates and historical versions', async () => {
  const db = database([row]);
  const result = await createPostgresLegacyEventImageInventoryReader(db).readSnapshot();
  assert.equal(result.ok, true);
  assert.equal(result.rows[0].owner_id, owner);
  assert.equal(result.digest, hash(JSON.stringify(result.rows)));
  assert.equal(db.statements.at(-1), 'COMMIT');
  for (const pool of [database([row], true), database([row,row]), database([{ ...row, archived_at:'2026-01-01' }]),
    database([{ ...row, name:'../photo.png' }]), database([{ ...row, size:'999999999' }])]) {
    const rejected = await createPostgresLegacyEventImageInventoryReader(pool).readSnapshot();
    assert.equal(rejected.ok, false);
    assert.equal(pool.statements.at(-1), 'ROLLBACK');
  }
});

test('copies only after stable independent bytes and metadata, including unreferenced files', async () => {
  const bytes = await sharp({ create:{ width:8, height:8, channels:3, background:'#336699' } }).png().toBuffer();
  const pool = database([{ ...row, size:String(bytes.length) }]);
  const inventoryReader = createPostgresLegacyEventImageInventoryReader(pool);
  const writes = [];
  const options = { inventoryReader, targetProfileIds:new Set([owner]),
    readSourceObject:async ref => { assert.equal(ref.key, row.name); return { bytes, contentType:'image/png' }; },
    inspectImage:async value => { const { format, width, height } = await sharp(value).metadata(); return { format, width, height }; },
    putArchivedEventImage:async image => { writes.push(image); return {
      target_key:image.target_key, owner_id:image.owner_id, sha256:image.sha256, created:true,
    }; } };
  const result = await migrateLegacyEventImageInventory(options);
  assert.equal(result.ok, true);
  assert.equal(result.source_object_count, 1);
  assert.equal(verifyLegacyEventImageInventoryEvidence(result), true);
  const missing = structuredClone(result);
  missing.manifest = [];
  missing.manifest_sha256 = hash(JSON.stringify(missing.manifest));
  assert.equal(verifyLegacyEventImageInventoryEvidence(missing), false);
  const substituted = structuredClone(result);
  substituted.manifest[0].sha256 = 'a'.repeat(64);
  substituted.manifest_sha256 = hash(JSON.stringify(substituted.manifest));
  assert.equal(verifyLegacyEventImageInventoryEvidence(substituted), false);
  const changedSource = structuredClone(result);
  changedSource.source_evidence[0].version = 'different';
  changedSource.source_content_digest = hash(JSON.stringify(changedSource.source_evidence));
  assert.equal(verifyLegacyEventImageInventoryEvidence(changedSource), false);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].bytes, bytes);
  writes.length = 0;
  let reads = 0;
  const changed = await migrateLegacyEventImageInventory({ ...options, readSourceObject:async () => ({
    bytes:++reads === 1 ? bytes : Buffer.alloc(bytes.length), contentType:'image/png',
  }) });
  assert.equal(changed.code, 'EVENT_IMAGE_SOURCE_BYTES_CHANGED');
  assert.equal(writes.length, 0);
  let snapshots = 0;
  const unstable = await migrateLegacyEventImageInventory({ ...options, inventoryReader:{ async readSnapshot() {
    const snapshot = await inventoryReader.readSnapshot();
    if (++snapshots === 2) { snapshot.rows[0].version = 'changed'; snapshot.digest = hash(JSON.stringify(snapshot.rows)); }
    return snapshot;
  } } });
  assert.equal(unstable.code, 'EVENT_IMAGE_SOURCE_INVENTORY_CHANGED');
  assert.equal(writes.length, 0);
  reads = 0;
  const changedBeforeWrite = await migrateLegacyEventImageInventory({ ...options, readSourceObject:async () => ({
    bytes:++reads < 3 ? bytes : Buffer.alloc(bytes.length), contentType:'image/png',
  }) });
  assert.equal(changedBeforeWrite.code, 'EVENT_IMAGE_SOURCE_BYTES_CHANGED');
  assert.equal(changedBeforeWrite.imported_count, 0);
  assert.equal(writes.length, 0);
  snapshots = 0;
  const changedAfterWrite = await migrateLegacyEventImageInventory({ ...options, inventoryReader:{ async readSnapshot() {
    const snapshot = await inventoryReader.readSnapshot();
    if (++snapshots === 3) { snapshot.rows[0].version = 'changed'; snapshot.digest = hash(JSON.stringify(snapshot.rows)); }
    return snapshot;
  } } });
  assert.equal(changedAfterWrite.code, 'EVENT_IMAGE_SOURCE_INVENTORY_CHANGED');
  assert.equal(changedAfterWrite.imported_count, 1);
});

test('default decoder preserves actual AVIF bytes and rejects corrupt images before writing', async () => {
  const bytes = await sharp({ create:{ width:8, height:8, channels:3, background:'#336699' } }).avif().toBuffer();
  const avif = { ...row, name:owner+'/event/photo.avif', size:String(bytes.length), mime:'image/avif' };
  const inventoryReader = createPostgresLegacyEventImageInventoryReader(database([avif]));
  let written;
  const options = { inventoryReader, targetProfileIds:new Set([owner]),
    readSourceObject:async () => ({ bytes, contentType:'image/avif' }),
    putArchivedEventImage:async image => { written = image; return {
      target_key:image.target_key, owner_id:image.owner_id, sha256:image.sha256, created:true,
    }; } };
  assert.equal((await migrateLegacyEventImageInventory(options)).ok, true);
  assert.equal(written.content_type, 'image/avif');
  assert.deepEqual(written.bytes, bytes);
  written = undefined;
  const rejected = await migrateLegacyEventImageInventory({ ...options,
    readSourceObject:async () => ({ bytes:Buffer.alloc(bytes.length), contentType:'image/avif' }) });
  assert.equal(rejected.ok, false);
  assert.equal(written, undefined);
});
