import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyPreviewPackage } from './verify-package.mjs';

test('extracted package rejects modified, missing and additional files', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-manifest-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = 'synthetic';
  const digest = createHash('sha256').update(data).digest('hex');
  const manifest = { version: 1, revision: 'a'.repeat(40), files: { 'example.txt': digest } };
  await writeFile(path.join(root, 'preview-manifest.json'), JSON.stringify(manifest));
  const file = path.join(root, 'example.txt');
  await assert.rejects(verifyPreviewPackage(root), /PACKAGE_FILE_MISSING/);
  await writeFile(file, data);
  assert.deepEqual(await verifyPreviewPackage(root), { revision: manifest.revision, files: 1 });
  await writeFile(file, 'changed');
  await assert.rejects(verifyPreviewPackage(root), /PACKAGE_HASH_MISMATCH/);
  await writeFile(file, data);
  await writeFile(path.join(root, 'extra.txt'), data);
  await assert.rejects(verifyPreviewPackage(root), /UNEXPECTED_PACKAGE_ENTRY/);
});

test('manifest traversal and symbolic links are rejected', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'preview-manifest-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = { version: 1, revision: 'a'.repeat(40), files: { '../outside': 'b'.repeat(64) } };
  const file = path.join(root, 'preview-manifest.json');
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(verifyPreviewPackage(root), /INVALID_MANIFEST/);
  manifest.files = { 'link': 'b'.repeat(64) };
  await writeFile(file, JSON.stringify(manifest));
  await symlink(file, path.join(root, 'link'));
  await assert.rejects(verifyPreviewPackage(root), /UNEXPECTED_PACKAGE_ENTRY/);
});
