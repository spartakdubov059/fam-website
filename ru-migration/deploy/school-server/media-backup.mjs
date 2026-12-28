// Offline only. Stop all writers and coordinate the database snapshot separately.
import { constants, lstatSync, realpathSync } from 'node:fs';
import { mkdir, open, readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, dirname } from 'node:path';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { isPrivateAccountMediaKey } from '../../app/backend/media/account-media-keys.mjs';

const MAX = 16 * 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');
function privateDir(path) {
  if (!isAbsolute(path) || realpathSync(path) !== path) throw Error('private_directory_required');
  const st = lstatSync(path);
  if (!st.isDirectory() || (st.mode & 0o077)) throw Error('private_directory_required');
}
async function readPrivate(path, max) {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await f.stat();
    if (!st.isFile() || (st.mode & 0o077) || st.size < 1 || st.size > max) throw Error('invalid_private_file');
    const data = await f.readFile();
    if (data.length !== st.size) throw Error('file_changed');
    return data;
  } finally { await f.close(); }
}
async function writePrivate(path, data) {
  const f = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await f.writeFile(data); await f.sync(); } finally { await f.close(); }
}
async function syncDirectory(path) {
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await f.sync(); } finally { await f.close(); }
}
function seal(key, data, context) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}
function unseal(key, data, context) {
  if (data.length < 29) throw Error('invalid_encrypted_backup');
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0,12));
  cipher.setAAD(Buffer.from(context)); cipher.setAuthTag(data.subarray(12,28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
}
async function inventory(root) {
  const keys = [];
  async function walk(dir, prefix = '', depth = 0) {
    if (depth > 3) throw Error('invalid_media_inventory');
    privateDir(dir);
    for (const entry of await readdir(dir, { withFileTypes:true })) {
      const key = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (depth === 0 && !['pending','legacy-event-images'].includes(entry.name)) throw Error('invalid_media_inventory');
        if (depth === 1 && !/^[0-9a-f-]{36}$/i.test(entry.name)) throw Error('invalid_media_inventory');
        await walk(join(dir, entry.name), key, depth + 1);
      } else {
        if (!entry.isFile() || !isPrivateAccountMediaKey(key)) throw Error('invalid_media_inventory');
        keys.push(key);
        if (keys.length > 100000) throw Error('media_inventory_limit');
      }
    }
  }
  await walk(root);
  return keys.sort();
}
function outside(root, target) {
  const rel = relative(root, target);
  return rel.startsWith('..' + '/') || rel === '..';
}
function checkKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('invalid_backup_key');
}
export async function backupMedia({ root, destination, key }) {
  checkKey(key); privateDir(root); privateDir(dirname(destination));
  if (!isAbsolute(destination) || !outside(root, destination)) throw Error('separate_backup_directory_required');
  const keys = await inventory(root);
  await mkdir(destination, { mode:0o700 }); // Exclusive. An interrupted backup has no manifest.
  const entries = [];
  for (const objectKey of keys) {
    const bytes = await readPrivate(join(root, objectKey), MAX);
    const index = entries.length;
    const filename = String(index) + '.enc';
    await writePrivate(join(destination, filename), seal(key, bytes, 'volna-media-v1:' + index));
    entries.push({ key:objectKey, size:bytes.length, sha256:hash(bytes) });
  }
  // Detect changes in the set. Writers must still be stopped to ensure consistency.
  if (JSON.stringify(await inventory(root)) !== JSON.stringify(keys)) throw Error('media_changed');
  await writePrivate(join(destination, 'manifest.enc'), seal(key, Buffer.from(JSON.stringify({ version:1, entries })), 'volna-media-manifest-v1'));
  await syncDirectory(destination);
  await syncDirectory(dirname(destination));
  return entries.length;
}
export async function restoreMedia({ source, destination, key }) {
  checkKey(key); privateDir(source); privateDir(dirname(destination));
  if (!isAbsolute(destination) || !outside(source, destination)) throw Error('separate_restore_directory_required');
  const manifest = JSON.parse(unseal(key, await readPrivate(join(source, 'manifest.enc'), 64 * 1024 * 1024), 'volna-media-manifest-v1'));
  if (manifest.version !== 1 || !Array.isArray(manifest.entries) || manifest.entries.length > 100000) throw Error('invalid_backup_manifest');
  const seen = new Set();
  for (const entry of manifest.entries) {
    if (!isPrivateAccountMediaKey(entry.key) || seen.has(entry.key) || !Number.isSafeInteger(entry.size)
      || entry.size < 1 || entry.size > MAX || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw Error('invalid_backup_manifest');
    seen.add(entry.key);
  }
  await mkdir(destination, { mode:0o700 }); // Never overwrite an existing installation.
  const marker = join(destination, '.restore-incomplete');
  await writePrivate(marker, Buffer.from('Incomplete restore. Do not mount this directory.'));
  for (const [index, entry] of manifest.entries.entries()) {
    const bytes = unseal(key, await readPrivate(join(source, String(index) + '.enc'), MAX + 28), 'volna-media-v1:' + index);
    if (bytes.length !== entry.size || hash(bytes) !== entry.sha256) throw Error('backup_checksum_mismatch');
    const path = join(destination, entry.key);
    await mkdir(dirname(path), { recursive:true, mode:0o700 });
    await writePrivate(path, bytes);
    await syncDirectory(dirname(path));
  }
  await unlink(marker);
  await syncDirectory(destination);
  await syncDirectory(dirname(destination));
  return manifest.entries.length;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [operation, source, destination, keyFile] = process.argv.slice(2);
    if (!['backup','restore'].includes(operation) || ![source,destination,keyFile].every(p => typeof p === 'string' && isAbsolute(p))) throw Error();
    privateDir(dirname(keyFile));
    const key = await readPrivate(keyFile, 32);
    const count = operation === 'backup' ? await backupMedia({ root:source, destination, key })
      : await restoreMedia({ source, destination, key });
    console.log(JSON.stringify({ ok:true, objects:count }));
  } catch {
    console.error('Операция не завершена. Проверьте конфигурацию и отдельный закрытый каталог результата.');
    process.exitCode = 1;
  }
}
