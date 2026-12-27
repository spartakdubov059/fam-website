import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareAgentEventArchive } from './legacy-agent-event-archive.mjs';
import { encodeAgentEventBackup, decodeAgentEventBackup } from './legacy-agent-event-backup.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = Date.parse('2026-12-16T12:00:00Z');
const rows = [{ source_id: '12', task_id: 'edededed-eded-4ded-8ded-edededed0001', event_type: 'completed',
  actor_code: 'system', source_digest: 'a'.repeat(64), created_at: '2026-12-15T10:00:00.123456Z' }];
const plan = await prepareAgentEventArchive({ reader: { readSnapshot: async () => ({ ok: true, rows, digest: hash(rows) }) },
  decisions: [{ source_id: '12', source_digest: 'a'.repeat(64), decision: 'retain_minimized' }], nowMs: now });

test('minimized archive round trips without enabling live import', () => {
  const backup = encodeAgentEventBackup(plan, now);
  assert.equal(backup.ok, true);
  const restored = decodeAgentEventBackup(backup.bytes, backup.sha256, now);
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.plan, plan);
  assert.equal(restored.live_import_authorized, false);
});
test('tampering, expired retention and unrecognized fields fail closed', () => {
  const backup = encodeAgentEventBackup(plan, now);
  const changed = Buffer.from(backup.bytes); changed[10] ^= 1;
  assert.equal(decodeAgentEventBackup(changed, backup.sha256, now).code, 'ARCHIVE_BACKUP_DIGEST_MISMATCH');
  assert.equal(decodeAgentEventBackup(backup.bytes, backup.sha256, now + 181 * 86400000).code, 'ARCHIVE_RETENTION_REVIEW_REQUIRED');
  assert.equal(encodeAgentEventBackup({ ...plan, raw_summary: 'private' }, now).code, 'INVALID_ARCHIVE_PLAN');
});
