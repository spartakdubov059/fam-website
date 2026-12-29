import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTransferManifest, verifyTransferManifest } from './image-transfer.mjs';

test('offline manifest detects altered archives, wrong revisions and symlinks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'volna-transfer-'));
  const archive = join(dir, 'image.tar'), manifest = join(dir, 'manifest.json');
  const commit = 'a'.repeat(40);
  writeFileSync(archive, 'synthetic image archive');
  writeFileSync(manifest, JSON.stringify(createTransferManifest(archive, commit)));
  assert.equal(verifyTransferManifest(archive, manifest, commit), true);
  assert.throws(() => verifyTransferManifest(archive, manifest, 'b'.repeat(40)));
  writeFileSync(archive, 'changed image archive');
  assert.throws(() => verifyTransferManifest(archive, manifest, commit), /TRANSFER_DIGEST_MISMATCH/);
  const link = join(dir, 'link');
  symlinkSync(archive, link);
  assert.throws(() => createTransferManifest(link, commit), /TRANSFER_FILE_INVALID/);
  assert.throws(() => createTransferManifest(archive, 'main'), /INVALID_SOURCE_COMMIT/);
});
