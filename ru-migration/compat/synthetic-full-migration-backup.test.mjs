import test from 'node:test';
import assert from 'node:assert/strict';
import { sealSyntheticFullMigrationBackup, restoreSyntheticFullMigrationBackup } from './synthetic-full-migration-backup.mjs';

test('a full backup cannot omit or invent the reviewed agent history', async () => {
  for (const archive of [undefined, null, { ok: true, rows: [] }]) {
    const result = await sealSyntheticFullMigrationBackup({ catalogOptions: { plans: Array(18).fill(null).concat([archive]) } });
    assert.equal(result.code, 'AGENT_EVENT_ARCHIVE_REQUIRED');
    assert.equal(result.live_cutover_authorized, false);
  }
});

test('restore requires a transactional database before attempting any writes', async () => {
  const result = await restoreSyntheticFullMigrationBackup({ catalogRestore: {},
    readArchivedObject: async () => { throw Error('unexpected read'); },
    putArchivedEventImage: async () => { throw Error('unexpected write'); } });
  assert.equal(result.code, 'INVALID_FULL_MIGRATION_RESTORE');
});
