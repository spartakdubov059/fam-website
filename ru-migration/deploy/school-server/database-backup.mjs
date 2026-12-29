// Encrypt an operator-created database export. Never connects to a database.
import { constants } from 'node:fs';
import { open, realpath, lstat, link, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const MAGIC = Buffer.from('VOLNADB1');
const HEADER = MAGIC.length + 12;
async function privateDirectory(path) {
  if (!isAbsolute(path) || await realpath(path) !== path) throw Error('private_directory_required');
  const stat = await lstat(path);
  if (!stat.isDirectory() || (stat.mode & 0o077)) throw Error('private_directory_required');
}
async function privateInput(path) {
  if (!isAbsolute(path)) throw Error('private_file_required');
  await privateDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size < 1) throw Error('private_file_required');
    return { file, size:stat.size, mtimeMs:stat.mtimeMs, ctimeMs:stat.ctimeMs };
  } catch (error) { await file.close(); throw error; }
}
async function syncDirectory(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { await file.sync(); } finally { await file.close(); }
}
async function writeAll(file, bytes, position) {
  let written = 0;
  while (written < bytes.length) {
    const result = await file.write(bytes, written, bytes.length - written, position + written);
    if (!result.bytesWritten) throw Error('write_failed');
    written += result.bytesWritten;
  }
}

export async function transformDatabaseBackup({ operation, source, destination, key }) {
  if (!['backup','restore'].includes(operation) || !Buffer.isBuffer(key) || key.length !== 32
      || !isAbsolute(destination) || source === destination) throw Error('invalid_backup_configuration');
  await privateDirectory(dirname(destination));
  const { file:input, size, mtimeMs, ctimeMs } = await privateInput(source);
  let output;
  const partial = destination + '.incomplete';
  try {
    let header, transform, start, end;
    if (operation === 'backup') {
      header = Buffer.concat([MAGIC, randomBytes(12)]);
      transform = createCipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
      transform.setAAD(header);
      start = 0; end = size - 1;
    } else {
      if (size <= HEADER + 16) throw Error('invalid_encrypted_backup');
      header = Buffer.alloc(HEADER);
      const tag = Buffer.alloc(16);
      if ((await input.read(header, 0, HEADER, 0)).bytesRead !== HEADER
          || (await input.read(tag, 0, 16, size - 16)).bytesRead !== 16
          || !header.subarray(0, MAGIC.length).equals(MAGIC)) throw Error('invalid_encrypted_backup');
      transform = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
      transform.setAAD(header); transform.setAuthTag(tag);
      start = HEADER; end = size - 17;
      // Authenticate the complete ciphertext before creating any plaintext.
      const verify = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
      verify.setAAD(header); verify.setAuthTag(tag);
      const scratch = Buffer.alloc(256 * 1024);
      for (let offset = start; offset <= end;) {
        const { bytesRead } = await input.read(scratch, 0, Math.min(scratch.length, end - offset + 1), offset);
        if (!bytesRead) throw Error('source_changed');
        verify.update(scratch.subarray(0, bytesRead)); offset += bytesRead;
      }
      verify.final();
    }
    // Exclusive partial file. On failure it remains private and is never published.
    output = await open(partial, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    let position = 0;
    if (operation === 'backup') {
      await writeAll(output, header, 0);
      position = HEADER;
    }
    const buffer = Buffer.alloc(256 * 1024);
    for (let offset = start; offset <= end;) {
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, end - offset + 1), offset);
      if (!bytesRead) throw Error('source_changed');
      const chunk = transform.update(buffer.subarray(0, bytesRead));
      await writeAll(output, chunk, position);
      position += chunk.length; offset += bytesRead;
    }
    const final = transform.final();
    await writeAll(output, final, position);
    position += final.length;
    const after = await input.stat();
    if (after.size !== size || after.mtimeMs !== mtimeMs || after.ctimeMs !== ctimeMs) throw Error('source_changed');
    if (operation === 'backup') {
      const tag = transform.getAuthTag();
      await writeAll(output, tag, position);
    }
    await output.sync();
    await link(partial, destination); // Never overwrite an existing backup or restore.
    await syncDirectory(dirname(destination));
    await unlink(partial);
    await syncDirectory(dirname(destination));
  } finally {
    if (output) await output.close();
    await input.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [operation, source, destination, keyFile, ...extra] = process.argv.slice(2);
    if (extra.length || ![source,destination,keyFile].every(p => typeof p === 'string' && isAbsolute(p))) throw Error();
    const { file, size } = await privateInput(keyFile);
    let key;
    try { if (size !== 32) throw Error(); key = await file.readFile(); }
    finally { await file.close(); }
    try { await transformDatabaseBackup({ operation, source, destination, key }); }
    finally { key.fill(0); }
    console.log(JSON.stringify({ ok:true }));
  } catch {
    console.error('Операция не завершена. Проверьте закрытые пути и возможный файл .incomplete.');
    process.exitCode = 1;
  }
}
