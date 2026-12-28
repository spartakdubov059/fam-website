import { timingSafeEqual } from 'node:crypto';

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
