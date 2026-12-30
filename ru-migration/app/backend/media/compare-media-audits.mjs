import { timingSafeEqual } from 'node:crypto';
import { constants, open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Compare independently obtained offline audits after restoring the same snapshot.
export function compareMediaAudits(before, after) {
  const valid = a => a?.ok === true && Number.isSafeInteger(a.objects) && a.objects >= 0
    && Number.isSafeInteger(a.referenced_objects) && a.referenced_objects >= 0
    && a.referenced_objects <= a.objects && typeof a.content_sha256 === 'string'
    && /^[a-f0-9]{64}$/.test(a.content_sha256);
  if (!valid(before) || !valid(after)) return { ok:false, code:'INVALID_MEDIA_AUDIT' };
  const same = before.objects === after.objects && before.referenced_objects === after.referenced_objects
    && timingSafeEqual(Buffer.from(before.content_sha256,'hex'), Buffer.from(after.content_sha256,'hex'));
  return same ? { ok:true } : { ok:false, code:'RESTORED_MEDIA_MISMATCH' };
}

async function readAudit(path) {
  if (!isAbsolute(path)) throw Error('absolute_path_required');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > 4096) throw Error('invalid_audit_file');
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let result = { ok:false, code:'INVALID_MEDIA_AUDIT' };
  try {
    if (process.argv.length !== 4) throw Error();
    result = compareMediaAudits(await readAudit(process.argv[2]), await readAudit(process.argv[3]));
  } catch { /* Do not print file contents or paths. */ }
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
