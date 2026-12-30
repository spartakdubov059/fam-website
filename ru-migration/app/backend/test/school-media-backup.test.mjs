import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { createFilesystemPrivateStore } from '../media/filesystem-private-store.mjs';
import { auditPrivateMedia } from '../media/media-integrity-audit.mjs';
import { compareMediaAudits } from '../media/compare-media-audits.mjs';
import { backupMedia, restoreMedia } from '../../../deploy/school-server/media-backup.mjs';

test('encrypted offline media backup restores exact bytes and rejects corruption', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'volna-backup-')));
  const root = join(parent, 'media'), backup = join(parent, 'backup'), restored = join(parent, 'restored');
  await mkdir(root, { mode:0o700 });
  const store = createFilesystemPrivateStore(root), key = randomBytes(32);
  try {
    const png = await sharp({ create:{ width:8, height:8, channels:3, background:'green' } }).png().toBuffer();
    const owner = '123e4567-e89b-42d3-a456-426614174000';
    const item = await store.put({ userId:owner, bytes:png, contentType:'image/png' });
    const bytes = await store.get(item.key);
    const sql = { begin:async fn => {
      let i = 0;
      const lists = [[{ object_key:item.key, user_id:owner, status:'linked' }], [{ id:'listing-1', school_id:'school-1', image_key:item.key, user_id:owner }], [], [], []];
      return fn(async () => [lists[i++]]);
    } };
    const before = await auditPrivateMedia({ sql, store, writersStopped:true });
    assert.equal(before.ok, true, JSON.stringify(before));
    assert.equal(await backupMedia({ root, destination:backup, key }), 1);
    const encrypted = await readFile(join(backup, '0.enc'));
    assert.equal(encrypted.includes(bytes), false);
    await assert.rejects(restoreMedia({ source:backup, destination:join(parent, 'wrong-key'), key:randomBytes(32) }));
    assert.equal(await restoreMedia({ source:backup, destination:restored, key }), 1);
    const recovered = createFilesystemPrivateStore(restored);
    try {
      assert.deepEqual(await recovered.get(item.key), bytes);
      const after = await auditPrivateMedia({ sql, store:recovered, writersStopped:true });
      assert.equal(compareMediaAudits(before, after).ok, true);
    } finally { recovered.close(); }
    await assert.rejects(restoreMedia({ source:backup, destination:restored, key }));
    encrypted[encrypted.length - 1] ^= 1;
    await writeFile(join(backup, '0.enc'), encrypted);
    const failed = join(parent, 'failed');
    await assert.rejects(restoreMedia({ source:backup, destination:failed, key }));
    assert.throws(() => createFilesystemPrivateStore(failed), /invalid_private_media_root/);
  } finally { store.close(); await rm(parent, { recursive:true, force:true }); }
});
