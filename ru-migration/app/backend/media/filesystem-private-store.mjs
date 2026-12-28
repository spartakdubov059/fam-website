import { constants, lstatSync, realpathSync } from 'node:fs';
import { mkdir, lstat, open, readdir, link, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { isPrivateAccountMediaKey } from './account-media-keys.mjs';
import { createS3PendingImageStore } from './s3-pending-store.mjs';

const types = { webp:'image/webp', jpg:'image/jpeg', png:'image/png', gif:'image/gif', avif:'image/avif' };
const missing = () => Object.assign(Error('private_object_not_found'), { name:'NoSuchKey' });
const conflict = () => Object.assign(Error('private_object_exists'), { name:'PreconditionFailed' });

// The root must be provisioned by the operator on a private, persistent volume.
// The existing image adapter retains all decoding, ownership and checksum checks.
export function createFilesystemPrivateStore(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) throw new TypeError('invalid_private_media_root');
  let base;
  try {
    const stat = lstatSync(root);
    if (!stat.isDirectory() || (stat.mode & 0o077) || realpathSync(root) !== root) throw Error();
    try { lstatSync(join(root, '.restore-incomplete')); throw Error('incomplete_restore'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    base = root;
  } catch { throw new TypeError('invalid_private_media_root'); }

  async function directory(parts, create = false) {
    let path = base;
    for (const part of parts) {
      path = join(path, part);
      if (create) {
        try { await mkdir(path, { mode:0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      }
      const stat = await lstat(path);
      if (!stat.isDirectory() || (stat.mode & 0o077)) throw Error('unsafe_private_directory');
    }
    return path;
  }
  async function location(key, create = false) {
    if (!isPrivateAccountMediaKey(key)) throw new TypeError('invalid_private_object_key');
    const parts = key.split('/');
    const name = parts.pop();
    return { dir:await directory(parts, create), name };
  }
  async function read({ Key }) {
    let file;
    try {
      const { dir, name } = await location(Key);
      file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await file.stat();
      const max = Key.startsWith('pending/') ? 2 * 1024 * 1024 : 16 * 1024 * 1024;
      if (!stat.isFile() || (stat.mode & 0o077) || stat.size < 1 || stat.size > max) throw Error('invalid_private_object');
      const bytes = await file.readFile();
      return { ContentType:types[name.split('.').at(-1).toLowerCase()], ContentLength:bytes.length, Body:Readable.from([bytes]) };
    } catch (e) { if (e.code === 'ENOENT') throw missing(); throw e; }
    finally { await file?.close().catch(() => {}); }
  }
  async function write({ Key, Body, IfNoneMatch }) {
    if (!Buffer.isBuffer(Body) || Body.length < 1 || Body.length > 16 * 1024 * 1024) throw Error('invalid_private_object');
    const { dir, name } = await location(Key, true);
    const temp = join(dir, '.write-' + randomUUID());
    const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try { await file.writeFile(Body); await file.sync(); } finally { await file.close(); }
      if (IfNoneMatch === '*') {
        try { await link(temp, join(dir, name)); } catch (e) { if (e.code === 'EEXIST') throw conflict(); throw e; }
      } else await rename(temp, join(dir, name));
      const parent = await open(dir, constants.O_RDONLY);
      try { await parent.sync(); } finally { await parent.close(); }
    } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
  }
  async function remove({ Key }) {
    try {
      const { dir, name } = await location(Key);
      const path = join(dir, name);
      const stat = await lstat(path);
      if (!stat.isFile()) throw Error('unsafe_private_object');
      await unlink(path);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  async function list({ Prefix, ContinuationToken, MaxKeys = 1000 }) {
    if (typeof Prefix !== 'string' || !/^(?:pending|legacy-event-images)\/[0-9a-f-]{36}\/$/i.test(Prefix))
      throw new TypeError('invalid_private_prefix');
    let entries;
    try { entries = await readdir(await directory(Prefix.split('/').filter(Boolean)), { withFileTypes:true }); }
    catch (e) { if (e.code === 'ENOENT') entries = []; else throw e; }
    const keys = [];
    for (const entry of entries) {
      // Interrupted writes are invisible until linked into place.
      if (/^\.write-[0-9a-f-]{36}$/.test(entry.name) && entry.isFile()) continue;
      const key = Prefix + entry.name;
      if (!entry.isFile() || !isPrivateAccountMediaKey(key)) throw Error('invalid_private_inventory');
      keys.push(key);
    }
    keys.sort();
    const offset = ContinuationToken === undefined ? 0 : Number(ContinuationToken);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > keys.length) throw Error('invalid_private_cursor');
    const end = Math.min(offset + Math.min(MaxKeys, 1000), keys.length);
    return { Contents:keys.slice(offset, end).map(Key => ({ Key })), IsTruncated:end < keys.length,
      ...(end < keys.length ? { NextContinuationToken:String(end) } : {}) };
  }
  return createS3PendingImageStore({ FAM_RU_S3_ENDPOINT:'http://127.0.0.1',
    FAM_RU_S3_BUCKET:'private-local', FAM_RU_S3_ACCESS_KEY_ID:'local', FAM_RU_S3_SECRET_ACCESS_KEY:'local' },
    { send:write, get:read, remove, list, head:read,
      checkBucket:async () => { const stat = await lstat(base); if (!stat.isDirectory() || (stat.mode & 0o077)) throw Error(); },
      signUrl:async () => { throw Error('private_signed_urls_unavailable'); } });
}
