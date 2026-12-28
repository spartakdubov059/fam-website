import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, symlink, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createFilesystemPrivateStore } from '../media/filesystem-private-store.mjs';

const owner = '123e4567-e89b-42d3-a456-426614174000';
const other = '123e4567-e89b-42d3-a456-426614174001';
const hash = data => createHash('sha256').update(data).digest('hex');

test('private filesystem media supports verified retries, readback and scoped deletion', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'volna-media-')));
  const root = join(parent, 'volume');
  await mkdir(root, { mode:0o700 });
  const store = createFilesystemPrivateStore(root);
  try {
    assert.equal(await store.checkAvailability(), true);
    const png = await sharp({ create:{ width:8, height:8, channels:3, background:'red' } }).png().toBuffer();
    let reserved;
    const input = { userId:owner, bytes:png, contentType:'image/png', idempotencyKey:'a'.repeat(32),
      beforeWrite:async key => { reserved = key; } };
    const first = await store.put(input);
    assert.equal(first.key, reserved);
    assert.equal(first.created, true);
    const retry = await store.put(input);
    assert.equal(retry.created, false);
    const bytes = await store.get(first.key);
    assert.equal(hash(bytes), first.sha256);
    assert.equal((await stat(join(root, first.key))).mode & 0o077, 0);
    assert.equal(await store.putVerifiedPrivateImage({ key:first.key, bytes, sha256:hash(bytes) }), false);
    const different = await sharp({ create:{ width:8, height:8, channels:3, background:'blue' } }).png().toBuffer();
    await assert.rejects(store.put({ ...input, bytes:different }), /incompatible object|different bytes/);
    const source_key = owner + '/event.png';
    const target_key = 'legacy-event-images/' + owner + '/' + hash(source_key).slice(0,20) + '-' + hash(png) + '.png';
    const archive = { source_key, owner_id:owner, target_key, content_type:'image/png', size:png.length, sha256:hash(png), bytes:png };
    assert.equal((await store.putArchivedEventImage(archive)).created, true);
    assert.equal((await store.putArchivedEventImage(archive)).created, false);
    const ids = await store.listArchivedEventImageIds(owner);
    assert.equal(ids.length, 1);
    assert.deepEqual(await store.getArchivedEventImage(owner, ids[0]), png);
    assert.equal((await store.listAccountObjects(owner)).length, 2);
    await assert.rejects(store.delete(first.key, other), /invalid private image key/);
    await store.delete(first.key, owner);
    await store.delete(target_key, owner);
    assert.deepEqual(await store.listAccountObjects(owner), []);
    await assert.rejects(store.get(first.key));
    await assert.rejects(store.get('../../etc/passwd'));
  } finally { store.close(); await rm(parent, { recursive:true, force:true }); }
});

test('rejects symlinked roots and object directories', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'volna-media-links-')));
  const root = join(parent, 'volume'), outside = join(parent, 'outside');
  await mkdir(root, { mode:0o700 }); await mkdir(outside, { mode:0o700 });
  await symlink(root, join(parent, 'alias')); await symlink(outside, join(root, 'pending'));
  try {
    assert.throws(() => createFilesystemPrivateStore(join(parent, 'alias')), /invalid_private_media_root/);
    const store = createFilesystemPrivateStore(root);
    try {
      await assert.rejects(store.get('pending/' + owner + '/' + other + '.webp'), /unsafe_private_directory/);
      await assert.rejects(store.listAccountObjects(owner), /unsafe_private_directory/);
    } finally { store.close(); }
  } finally { await rm(parent, { recursive:true, force:true }); }
});
