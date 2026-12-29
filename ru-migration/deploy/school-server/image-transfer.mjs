// Offline transfer integrity only. Does not build, load or start images.
import { constants, openSync, closeSync, fstatSync, readSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function inspectFile(path, limit, consume) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = fstatSync(fd);
    if (!before.isFile() || before.size < 1 || before.size > limit) throw Error();
    const result = consume(fd, before.size);
    const after = fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw Error();
    return result;
  } catch { throw Error('TRANSFER_FILE_INVALID'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function inspectImageArchive(path) {
  return inspectFile(path, 64 * 1024 ** 3, (fd, bytes) => {
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    let remaining = bytes;
    while (remaining) {
      const count = readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null);
      if (!count) throw Error();
      hash.update(buffer.subarray(0, count));
      remaining -= count;
    }
    return { bytes, sha256: hash.digest('hex') };
  });
}

export function createTransferManifest(archive, commit) {
  if (!/^[a-f0-9]{40}$/.test(commit || '')) throw Error('INVALID_SOURCE_COMMIT');
  return { version: 1, source_commit: commit, ...inspectImageArchive(archive) };
}

export function verifyTransferManifest(archive, manifestPath, expectedCommit) {
  if (!/^[a-f0-9]{40}$/.test(expectedCommit || '')) throw Error('INVALID_SOURCE_COMMIT');
  const manifest = inspectFile(manifestPath, 4096, fd => JSON.parse(readFileSync(fd, 'utf8')));
  if (Object.keys(manifest).sort().join(',') !== 'bytes,sha256,source_commit,version'
      || manifest.version !== 1 || manifest.source_commit !== expectedCommit) throw Error('TRANSFER_MANIFEST_INVALID');
  const actual = inspectImageArchive(archive);
  if (manifest.bytes !== actual.bytes || manifest.sha256 !== actual.sha256) throw Error('TRANSFER_DIGEST_MISMATCH');
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, archive, manifest, commit] = process.argv;
  try {
    if (process.argv.length !== 6) throw Error();
    if (action === 'create') {
      writeFileSync(manifest, JSON.stringify(createTransferManifest(archive, commit), null, 2) + '\n',
        { flag: 'wx', mode: 0o600 });
    } else if (action === 'verify') verifyTransferManifest(archive, manifest, commit);
    else throw Error();
    console.log('TRANSFER_OK');
  } catch { console.error('TRANSFER_FAILED'); process.exitCode = 1; }
}
