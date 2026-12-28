import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createYdbCredentials, getYdbDiscoveryOptions } from '../auth/ydb-credentials.mjs';

test('discovery can only be disabled explicitly for a loopback local database', () => {
  assert.deepEqual(getYdbDiscoveryOptions({}), {});
  assert.deepEqual(getYdbDiscoveryOptions({ FAM_RU_YDB_LOCAL_NO_DISCOVERY: '1',
    FAM_RU_DATABASE_URL: 'grpc://127.0.0.1:2137/local' }), { 'ydb.sdk.enable_discovery': false });
  for (const url of ['grpc://example.test:2137/local', 'grpcs://127.0.0.1:2137/local',
    'grpc://127.0.0.1:2137/production', 'grpc://user@127.0.0.1:2137/local',
    'grpc://127.0.0.1:2137/local?other=1']) {
    assert.throws(() => getYdbDiscoveryOptions({ FAM_RU_YDB_LOCAL_NO_DISCOVERY: '1', FAM_RU_DATABASE_URL: url }));
  }
  assert.throws(() => getYdbDiscoveryOptions({ FAM_RU_YDB_LOCAL_NO_DISCOVERY: 'yes' }));
});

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

test('rotated file credentials supply the SDK gRPC middleware on each request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-token-middleware-'));
  try {
    const file = join(dir, 'token');
    await writeFile(file, 'synthetic-token-one', { mode: 0o600 });
    const provider = createYdbCredentials({ FAM_RU_YDB_IAM_TOKEN_FILE: file });
    const tickets = [];
    const call = { request: {}, async *next(request, options) {
      tickets.push(options.metadata.get('x-ydb-auth-ticket'));
      yield 'ok';
    } };
    const invoke = async () => {
      for await (const response of provider.middleware(call, {})) assert.equal(response, 'ok');
    };
    await invoke();
    await writeFile(file, 'synthetic-token-two');
    await invoke();
    assert.deepEqual(tickets, ['synthetic-token-one', 'synthetic-token-two']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('self-hosted YDB requires TLS and a private regular password file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-ydb-static-'));
  try {
    const file = join(dir, 'password'), link = join(dir, 'link');
    await writeFile(file, 'synthetic-password\n', { mode: 0o600 });
    const env = { FAM_RU_DATABASE_URL: 'grpcs://ydb.example.test:2135/local',
      FAM_RU_YDB_STATIC_USER: 'volna_app', FAM_RU_YDB_PASSWORD_FILE: file };
    assert.equal(typeof createYdbCredentials(env).getToken, 'function');
    for (const change of [{ FAM_RU_DATABASE_URL: 'grpc://ydb.example.test:2135/local' },
      { FAM_RU_YDB_STATIC_USER: '' }, { FAM_RU_YDB_IAM_TOKEN_FILE: file },
      { FAM_RU_YDB_METADATA_URL: 'http://example.test' }, { FAM_RU_YDB_PASSWORD_FILE: 'relative' }])
      assert.throws(() => createYdbCredentials({ ...env, ...change }), /invalid_ydb_credentials_configuration/);
    await symlink(file, link);
    assert.throws(() => createYdbCredentials({ ...env, FAM_RU_YDB_PASSWORD_FILE: link }), /ydb_password_unavailable/);
    await chmod(file, 0o644);
    assert.throws(() => createYdbCredentials(env), /ydb_password_unavailable/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
