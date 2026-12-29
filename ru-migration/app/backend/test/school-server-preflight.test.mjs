import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { inspectSchoolServer } from '../../../deploy/school-server/preflight.mjs';

test('future school host preflight is offline and rejects unsafe configuration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'volna-school-host-'));
  try {
    const secrets = join(dir, 'secrets'), envFile = join(dir, 'server.env');
    await mkdir(secrets, { mode: 0o700 });
    for (const name of ['ydb-password','smtp-password'])
      await writeFile(join(secrets, name), 'synthetic-secret', { mode: 0o600 });
    const env = {
      FAM_RU_DATABASE_URL:'grpcs://ydb.example.test:2135/local', FAM_RU_YDB_STATIC_USER:'volna_app',
      FAM_RU_YANDEX_CLIENT_ID:'synthetic-client', FAM_RU_YANDEX_REDIRECT_URI:'https://school.example.test/auth/yandex/callback',
      FAM_RU_SESSION_SECRET:'a'.repeat(32), FAM_RU_SAFETY_HMAC_KEY:'b'.repeat(32),
      FAM_RU_MEDIA_STORAGE:'filesystem',
      FAM_RU_MAIL_TRANSPORT:'smtp', FAM_RU_SMTP_HOST:'mail.example.test', FAM_RU_SMTP_PORT:'465',
      FAM_RU_SMTP_USER:'synthetic-user', FAM_RU_SMTP_FROM:'test@example.test'
    };
    const write = async value => writeFile(envFile, Object.entries(value).map(([k,v])=>k+'='+v).join('\n'), { mode:0o600 });
    await write(env);
    assert.deepEqual(inspectSchoolServer(envFile, secrets), []);
    const media = join(dir, 'media');
    await mkdir(media, { mode:0o700 });
    assert.deepEqual(inspectSchoolServer(envFile, secrets, { mediaDir:media }), []);
    assert.ok(inspectSchoolServer(envFile, secrets, { mediaDir:secrets }).includes('private_media_directory_required'));
    const nestedMedia = join(secrets, 'nested-media');
    await mkdir(nestedMedia, { mode:0o700 });
    assert.ok(inspectSchoolServer(envFile, secrets, { mediaDir:nestedMedia }).includes('private_media_directory_required'));
    assert.ok(inspectSchoolServer(envFile, secrets, { mediaDir:dir }).includes('private_media_directory_required'));
    const nestedEnv = join(media, 'server.env');
    await writeFile(nestedEnv, Object.entries(env).map(([k,v])=>k+'='+v).join('\n'), { mode:0o600 });
    assert.ok(inspectSchoolServer(nestedEnv, secrets, { mediaDir:media }).includes('private_media_directory_required'));
    await chmod(media, 0o755);
    assert.ok(inspectSchoolServer(envFile, secrets, { mediaDir:media }).includes('private_media_directory_required'));
    await chmod(media, 0o700);
    const mediaLink = join(dir, 'media-link'); await symlink(media, mediaLink);
    assert.ok(inspectSchoolServer(envFile, secrets, { mediaDir:mediaLink }).includes('private_media_directory_required'));
    assert.ok(inspectSchoolServer(envFile, secrets, { privateCa:true }).includes('valid_private_ca_required:ydb-ca.pem'));
    const ca = rootCertificates.find(pem => {
      const cert = new X509Certificate(pem);
      return cert.ca && Date.parse(cert.validFrom) <= Date.now() && Date.parse(cert.validTo) > Date.now();
    });
    assert.ok(ca);
    await writeFile(join(secrets, 'ydb-ca.pem'), ca, { mode:0o600 });
    assert.deepEqual(inspectSchoolServer(envFile, secrets, { privateCa:true }), []);
    await writeFile(join(secrets, 'ydb-ca.pem'), ca + '\\nPRIVATE KEY', { mode:0o600 });
    assert.ok(inspectSchoolServer(envFile, secrets, { privateCa:true }).includes('valid_private_ca_required:ydb-ca.pem'));
    await write({ ...env, FAM_RU_DATABASE_URL:'grpc://ydb.example.test/local', NODE_OPTIONS:'--inspect' });
    const issues = inspectSchoolServer(envFile, secrets);
    assert.ok(issues.includes('invalid_url:FAM_RU_DATABASE_URL'));
    assert.ok(issues.includes('unexpected_environment_key'));
    assert.ok(!JSON.stringify(issues).includes('synthetic-secret'));
    await write({ ...env, FAM_RU_SMTP_PORT:'25' });
    assert.ok(inspectSchoolServer(envFile, secrets).includes('invalid_smtp_configuration'));
    for (const invalid of [{ FAM_RU_SMTP_USER:'x'.repeat(255) }, { FAM_RU_SMTP_FROM:'sender@example.1' }]) {
      await write({ ...env, ...invalid });
      assert.ok(inspectSchoolServer(envFile, secrets).includes('invalid_smtp_configuration'));
    }
    await write(env);
    await chmod(join(secrets, 'ydb-password'), 0o644);
    assert.ok(inspectSchoolServer(envFile, secrets).includes('private_secret_required:ydb-password'));
    await chmod(envFile, 0o644);
    assert.deepEqual(inspectSchoolServer(envFile, secrets), ['private_environment_file_required']);
    await chmod(envFile, 0o600);
    const link = join(dir, 'env-link'); await symlink(envFile, link);
    assert.deepEqual(inspectSchoolServer(link, secrets), ['private_environment_file_required']);
  } finally { await rm(dir, { recursive:true, force:true }); }
});
