// Bind encrypted database and media backups to one operator-declared snapshot.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { open, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

async function digest(path) {
  if (!isAbsolute(path) || await realpath(dirname(path)) !== dirname(path)) throw Error('invalid_path');
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || (dir.mode & 0o077)) throw Error('private_directory_required');
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await f.stat();
    if (!before.isFile() || (before.mode & 0o077)) throw Error('private_file_required');
    const hash = createHash('sha256');
    for await (const chunk of f.createReadStream({ autoClose:false })) hash.update(chunk);
    const after = await f.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
      throw Error('file_changed');
    return hash.digest('hex');
  } finally { await f.close(); }
}
function sign(payload, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('invalid_key');
  return createHmac('sha256', key).update(payload).digest('hex');
}
export async function makeBackupSet({ database, mediaManifest, snapshotId, key }) {
  if (typeof snapshotId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(snapshotId)) throw Error('invalid_snapshot_id');
  // Two names for the same inode cannot represent two backup components.
  const identity = async path => {
    const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { const stat = await f.stat(); return [stat.dev, stat.ino]; }
    finally { await f.close(); }
  };
  const [dbId, mediaId] = await Promise.all([identity(database), identity(mediaManifest)]);
  if (dbId[0] === mediaId[0] && dbId[1] === mediaId[1]) throw Error('distinct_components_required');
  const payload = JSON.stringify([1, snapshotId, await digest(database), await digest(mediaManifest)]);
  return { payload, mac:sign(payload, key) };
}
export async function verifyBackupSet({ receipt, database, mediaManifest, key }) {
  try {
    if (typeof receipt?.payload !== 'string' || receipt.payload.length > 512
        || typeof receipt.mac !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.mac)) return false;
    const expected = sign(receipt.payload, key);
    if (!timingSafeEqual(Buffer.from(expected,'hex'), Buffer.from(receipt.mac,'hex'))) return false;
    const values = JSON.parse(receipt.payload);
    if (!Array.isArray(values) || values.length !== 4 || values[0] !== 1) return false;
    const current = await makeBackupSet({ database, mediaManifest, snapshotId:values[1], key });
    return current.payload === receipt.payload;
  } catch { return false; }
}
async function privateRead(path, limit) {
  if (!isAbsolute(path) || await realpath(dirname(path)) !== dirname(path)) throw Error('invalid_path');
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || (dir.mode & 0o077)) throw Error('private_directory_required');
  const f = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await f.stat();
    if (!st.isFile() || (st.mode & 0o077) || st.size < 1 || st.size > limit) throw Error('invalid_file');
    return await f.readFile();
  } finally { await f.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [operation, database, mediaManifest, receiptPath, keyPath, snapshotId, ...extra] = process.argv.slice(2);
    if (!['create','verify'].includes(operation) || extra.length
        || ![database,mediaManifest,receiptPath,keyPath].every(p => typeof p === 'string' && isAbsolute(p))
        || (operation === 'verify' && snapshotId !== undefined)) throw Error();
    const key = await privateRead(keyPath, 32);
    try {
      if (operation === 'create') {
        const receipt = await makeBackupSet({ database, mediaManifest, snapshotId, key });
        if (await realpath(dirname(receiptPath)) !== dirname(receiptPath)) throw Error();
        const dir = await lstat(dirname(receiptPath));
        if (!dir.isDirectory() || (dir.mode & 0o077)) throw Error();
        const f = await open(receiptPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try { await f.writeFile(JSON.stringify(receipt)); await f.sync(); } finally { await f.close(); }
      } else {
        const receipt = JSON.parse(await privateRead(receiptPath, 1024));
        if (!await verifyBackupSet({ receipt, database, mediaManifest, key })) throw Error();
      }
    } finally { key.fill(0); }
    console.log(JSON.stringify({ ok:true }));
  } catch { console.error('backup_set_invalid'); process.exitCode = 1; }
}
