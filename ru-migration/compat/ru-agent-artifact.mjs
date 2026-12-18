import { createHash } from 'node:crypto';
import { constants, fstatSync, lstatSync, openSync, closeSync, readSync, writeFileSync, fsyncSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { RU_PRESENTATION_REVIEW_PATHS } from './ru-agent-patch-review.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const hex = (value, n) => typeof value === 'string' && value.length === n && /^[a-f0-9]+$/.test(value);
const ownedPrivate = stat => typeof process.getuid === 'function' && stat.uid === process.getuid() && (stat.mode & 0o077) === 0;
const digest = value => createHash('sha256').update(value).digest('hex');
export const isValidRuAgentArtifact = a => a && Object.keys(a).sort().join(',') === 'approvedPaths,claimToken,patch,patchSha256,revision,taskId'
  && uuid(a.taskId) && uuid(a.claimToken) && hex(a.revision, 40) && hex(a.patchSha256, 64)
  && typeof a.patch === 'string' && Buffer.byteLength(a.patch) <= 120000 && digest(a.patch) === a.patchSha256
  && Array.isArray(a.approvedPaths) && a.approvedPaths.length > 0
  && new Set(a.approvedPaths).size === a.approvedPaths.length
  && a.approvedPaths.every(p => RU_PRESENTATION_REVIEW_PATHS.includes(p));

export function isRuAgentArtifactDirectory(directory) {
  try {
  if (typeof directory !== 'string' || !isAbsolute(directory) || !constants.O_NOFOLLOW) return false;
  const stat = lstatSync(directory);
  return stat.isDirectory() && ownedPrivate(stat);
  } catch { return false; }
}

// The operator provisions a private directory. Never replace existing artifacts.
export function saveRuAgentArtifact({ directory, taskId, claimToken, revision, proposal } = {}) {
  let fd;
  try {
    const artifact = { taskId, claimToken, revision, patch: proposal?.patch,
      patchSha256: proposal?.review?.patch_sha256, approvedPaths: proposal?.review?.paths };
    if (!isRuAgentArtifactDirectory(directory) || !isValidRuAgentArtifact(artifact)) return false;
    const encoded = JSON.stringify(artifact);
    if (Buffer.byteLength(encoded) > 130000) return false;
    fd = openSync(join(directory, taskId + '.json'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, encoded);
    fsyncSync(fd);
    return true;
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function readRuAgentArtifact({ directory, taskId } = {}) {
  let fd;
  try {
    if (!uuid(taskId) || !isRuAgentArtifactDirectory(directory)) return null;
    fd = openSync(join(directory, taskId + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || !ownedPrivate(stat) || stat.size > 130000) return null;
    // Bound the read even if the file grows after fstat.
    const buffer = Buffer.alloc(130001);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (!count) break;
      offset += count;
    }
    if (offset > 130000 || offset !== stat.size) return null;
    const artifact = JSON.parse(buffer.toString('utf8', 0, offset));
    return isValidRuAgentArtifact(artifact) && artifact.taskId === taskId ? artifact : null;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
