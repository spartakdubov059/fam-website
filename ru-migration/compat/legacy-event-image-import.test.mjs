import test from 'node:test';
import assert from 'node:assert/strict';
import { importLegacyEventImageBatch } from './legacy-event-image-import.mjs';

const ownerA = '11111111-1111-4111-8111-111111111111';
const ownerB = '22222222-2222-4222-8222-222222222222';
const rows = [
  { key: `${ownerA}/event-1/photo.png`, bytes: Buffer.from('synthetic-png-one') },
  { key: `${ownerB}/event-2/photo.png`, bytes: Buffer.from('synthetic-png-two') },
];
const imageInspector = async bytes => bytes.toString().startsWith('synthetic-png')
  ? { format: 'png', width: 4, height: 3 }
  : { format: 'invalid', width: 0, height: 0 };
const options = { targetProfileIds: new Set([ownerA, ownerB]), inspectImage: imageInspector,
  maxBytes: 128, maxTotalBytes: 1024 };

test('prevalidates the full archive before writing and reports a verified private import receipt', async () => {
  const writes = [];
  const result = await importLegacyEventImageBatch(rows, { ...options, putArchivedEventImage: async image => {
    writes.push(image);
    return { target_key: image.target_key, owner_id: image.owner_id, sha256: image.sha256, created: true };
  } });
  assert.equal(result.ok, true);
  assert.equal(result.live_cutover_authorized, false);
  assert.equal(writes.length, 2);
  assert.deepEqual(result.imported.map(row => row.owner_id), [ownerA, ownerB]);

  const invalid = await importLegacyEventImageBatch([
    rows[0], { key: `${ownerB}/event-2/photo.png`, bytes: Buffer.from('not-an-image') },
  ], { ...options, putArchivedEventImage: async () => assert.fail('invalid batch must be rejected before writes') });
  assert.equal(invalid.code, 'EVENT_IMAGE_FORMAT_OR_DIMENSIONS_INVALID');
});

test('replays the complete batch safely after interruption using the storage writer idempotency', async () => {
  const stored = new Map();
  let calls = 0;
  let interrupted = false;
  const putArchivedEventImage = async image => {
    calls++;
    if (!interrupted && calls === 2) { interrupted = true; throw new Error('synthetic interruption'); }
    const prior = stored.get(image.target_key);
    if (prior && !prior.equals(image.bytes)) throw new Error('synthetic conflicting retry');
    stored.set(image.target_key, Buffer.from(image.bytes));
    return { target_key: image.target_key, owner_id: image.owner_id, sha256: image.sha256, created: !prior };
  };
  const first = await importLegacyEventImageBatch(rows, { ...options, putArchivedEventImage });
  assert.equal(first.code, 'EVENT_IMAGE_IMPORT_INTERRUPTED');
  assert.equal(first.imported.length, 1);
  assert.equal(first.next_index, 1);
  assert.equal(first.live_cutover_authorized, false);

  const resumed = await importLegacyEventImageBatch(rows, { ...options, putArchivedEventImage });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.imported.length, 2);
  assert.equal(resumed.imported[0].created, false, 'the completed first object was verified, not rewritten');
  assert.equal(resumed.imported[1].created, true);
  assert.equal(calls, 4);
});

test('rejects writer results that do not match the planned owner, key, and digest', async () => {
  const result = await importLegacyEventImageBatch(rows.slice(0, 1), { ...options,
    putArchivedEventImage: async image => ({ target_key: image.target_key, owner_id: ownerB, sha256: image.sha256, created: true }) });
  assert.equal(result.code, 'EVENT_IMAGE_IMPORT_RECEIPT_MISMATCH');
  assert.equal(result.imported.length, 0);
});
