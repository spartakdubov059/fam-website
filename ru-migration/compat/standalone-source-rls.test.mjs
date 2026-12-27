import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresAgentEventArchiveReader } from './legacy-agent-event-archive.mjs';
import { createPostgresLegacyProfileSnapshotReader } from './legacy-profile-source-export.mjs';
import { exportLegacySchoolCatalog } from './school-catalog-source-export.mjs';

for (const [name, read] of [
  ['agent events', pool => createPostgresAgentEventArchiveReader(pool).readSnapshot()],
  ['profiles', pool => createPostgresLegacyProfileSnapshotReader(pool).readSnapshot()],
  ['schools', pool => exportLegacySchoolCatalog({ pool })],
]) {
  test(name + ': RLS setup failure aborts before reading source rows', async () => {
    const calls = [];
    let released = false;
    const pool = { async connect() { return {
      async query(sql) {
        calls.push(sql);
        if (sql === 'SET LOCAL row_security = off') throw Error('private database failure');
        return { rows: [] };
      },
      release() { released = true; },
    }; } };
    const result = await read(pool);
    assert.equal(result.ok, false);
    assert.deepEqual(calls, ['BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
      'SET LOCAL row_security = off', 'ROLLBACK']);
    assert.equal(released, true);
    assert.doesNotMatch(JSON.stringify(result), /private database failure/);
  });
}
