import { createHash, timingSafeEqual } from 'node:crypto';
import { validateAgentEventArchivePlan } from './legacy-agent-event-archive.mjs';

// Minimized history only. The caller must protect the trusted digest separately.
// This envelope provides integrity checking, not encryption or authorization.
const maxBytes = 8 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => ({ ok: false, code, live_import_authorized: false });
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function encodeAgentEventBackup(plan, nowMs = Date.now()) {
  try {
    const checked = validateAgentEventArchivePlan(plan, nowMs);
    if (!checked.ok) return checked;
    const bytes = Buffer.from(JSON.stringify({ version: 1, plan: checked }), 'utf8');
    if (bytes.length > maxBytes) return fail('ARCHIVE_BACKUP_TOO_LARGE');
    return { ok: true, bytes, sha256: hash(bytes), live_import_authorized: false };
  } catch { return fail('INVALID_ARCHIVE_BACKUP'); }
}

export function decodeAgentEventBackup(bytes, expectedSha256, nowMs = Date.now()) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes || !hex(expectedSha256))
    return fail('INVALID_ARCHIVE_BACKUP_INPUT');
  if (!timingSafeEqual(Buffer.from(hash(bytes), 'hex'), Buffer.from(expectedSha256, 'hex')))
    return fail('ARCHIVE_BACKUP_DIGEST_MISMATCH');
  try {
    const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!envelope || Object.keys(envelope).length !== 2 || envelope.version !== 1 || !Object.hasOwn(envelope, 'plan'))
      return fail('UNSUPPORTED_ARCHIVE_BACKUP');
    const checked = validateAgentEventArchivePlan(envelope.plan, nowMs);
    return checked.ok ? { ok: true, plan: checked, live_import_authorized: false } : checked;
  } catch { return fail('INVALID_ARCHIVE_BACKUP'); }
}
