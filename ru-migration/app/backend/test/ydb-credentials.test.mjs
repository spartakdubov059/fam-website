import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createYdbCredentials } from '../auth/ydb-credentials.mjs';

test('external YDB credentials read rotated private tokens and reject unsafe files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-token-test-'));
  try {
    const file = join(dir, 'token'), link = join(dir, 'link');
    await writeFile(file, 'synthetic-token-one', { mode: 0o600 });
    const credentials = createYdbCredentials({ FAM_RU_YDB_IAM_TOKEN_FILE: file });
    assert.equal(await credentials.getToken(), 'synthetic-token-one');
    await writeFile(file, 'synthetic-token-two');
    assert.equal(await credentials.getToken(), 'synthetic-token-two');
    await chmod(file, 0o644);
    await assert.rejects(credentials.getToken(), /ydb_iam_token_unavailable/);
    await chmod(file, 0o600);
    await symlink(file, link);
    await assert.rejects(createYdbCredentials({ FAM_RU_YDB_IAM_TOKEN_FILE: link }).getToken(), /ydb_iam_token_unavailable/);
    assert.throws(() => createYdbCredentials({ FAM_RU_YDB_IAM_TOKEN_FILE: 'relative' }));
    assert.throws(() => createYdbCredentials({ FAM_RU_YDB_IAM_TOKEN_FILE: file, FAM_RU_YDB_METADATA_URL: 'http://example.test' }));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
