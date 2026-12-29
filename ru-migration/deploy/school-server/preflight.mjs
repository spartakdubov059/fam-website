// Offline validation only. Never connects, starts containers or prints values.
import { constants, openSync, fstatSync, readFileSync, closeSync, lstatSync, realpathSync, accessSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { parseEnv } from 'node:util';
import { X509Certificate } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

function privateFile(path, maxBytes) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw Error('private_file_required');
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size < 1 || stat.size > maxBytes) throw Error();
    return readFileSync(fd, 'utf8');
  } catch { throw Error('private_file_unavailable'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

function containsPath(directory, target) {
  const part = relative(directory, target);
  return part === '' || (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part));
}

export function inspectSchoolServer(envFile, secretsDir, { privateCa = false, mediaDir } = {}) {
  const issues = [];
  let env;
  try { env = parseEnv(privateFile(envFile, 32768)); }
  catch { return ['private_environment_file_required']; }
  const required = ['FAM_RU_DATABASE_URL','FAM_RU_YDB_STATIC_USER','FAM_RU_YANDEX_CLIENT_ID',
    'FAM_RU_YANDEX_REDIRECT_URI','FAM_RU_SESSION_SECRET','FAM_RU_SAFETY_HMAC_KEY',
    'FAM_RU_MEDIA_STORAGE','FAM_RU_MAIL_TRANSPORT','FAM_RU_SMTP_HOST',
    'FAM_RU_SMTP_PORT','FAM_RU_SMTP_USER','FAM_RU_SMTP_FROM'];
  for (const key of Object.keys(env)) if (!required.includes(key)) issues.push('unexpected_environment_key');
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(env.FAM_RU_YDB_STATIC_USER || '')) issues.push('invalid_ydb_user');
  for (const key of required) if (!env[key] || /REPLACE_WITH|[\r\n]/.test(env[key])) issues.push('missing_or_placeholder:' + key);
  for (const [key, protocol] of [['FAM_RU_DATABASE_URL','grpcs:'],['FAM_RU_YANDEX_REDIRECT_URI','https:']]) {
    try {
      const url = new URL(env[key]);
      if (url.protocol !== protocol || !url.hostname || url.username || url.password || url.hash
          || (key !== 'FAM_RU_DATABASE_URL' && url.search)
          || (key === 'FAM_RU_YANDEX_REDIRECT_URI' && url.pathname !== '/auth/yandex/callback')) throw Error();
    } catch { issues.push('invalid_url:' + key); }
  }
  if ((env.FAM_RU_SESSION_SECRET?.length ?? 0) < 32 || (env.FAM_RU_SAFETY_HMAC_KEY?.length ?? 0) < 32
      || env.FAM_RU_SESSION_SECRET === env.FAM_RU_SAFETY_HMAC_KEY) issues.push('independent_secrets_required');
  for (const key of ['FAM_RU_YDB_IAM_TOKEN_FILE','FAM_RU_YDB_METADATA_URL','FAM_RU_S3_YANDEX_METADATA',
    'FAM_RU_POSTBOX_YANDEX_METADATA','FAM_RU_LEGACY_LINK_ENABLED','FAM_RU_STAGE_ONLY'])
    if (env[key] && env[key] !== '0') issues.push('not_allowed_in_portable_preview:' + key);
  if (env.FAM_RU_MEDIA_STORAGE !== 'filesystem') issues.push('invalid_media_storage');
  if (env.FAM_RU_MAIL_TRANSPORT !== 'smtp' || env.FAM_RU_SMTP_PORT !== '465'
      || !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/.test(env.FAM_RU_SMTP_HOST || '')
      || typeof env.FAM_RU_SMTP_USER !== 'string' || !env.FAM_RU_SMTP_USER || env.FAM_RU_SMTP_USER.length > 254
      || /[\x00-\x1f\x7f]/.test(env.FAM_RU_SMTP_USER)
      || (env.FAM_RU_SMTP_FROM || '').length > 254
      || !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(env.FAM_RU_SMTP_FROM || '')) issues.push('invalid_smtp_configuration');
  for (const name of ['ydb-password','smtp-password']) {
    try {
      if (!isAbsolute(secretsDir)) throw Error();
      const value = privateFile(join(secretsDir, name), 16384).trim();
      if (!value || /REPLACE_WITH|[\x00-\x1f\x7f]/.test(value)) throw Error();
    } catch { issues.push('private_secret_required:' + name); }
  }
  if (privateCa) {
    try {
      if (!isAbsolute(secretsDir)) throw Error();
      const pem = privateFile(join(secretsDir, 'ydb-ca.pem'), 32768).trim();
      if (!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(pem)) throw Error();
      const certificate = new X509Certificate(pem);
      const now = Date.now();
      if (!certificate.ca || now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo)) throw Error();
    } catch { issues.push('valid_private_ca_required:ydb-ca.pem'); }
  }
  if (mediaDir !== undefined) {
    try {
      if (!isAbsolute(mediaDir) || !isAbsolute(secretsDir)) throw Error();
      const info = lstatSync(mediaDir);
      const media = realpathSync(mediaDir), secrets = realpathSync(secretsDir);
      if (!info.isDirectory() || (info.mode & 0o077) !== 0
          || containsPath(media, secrets) || containsPath(secrets, media)
          || containsPath(media, realpathSync(envFile))) throw Error();
      accessSync(mediaDir, constants.R_OK | constants.W_OK | constants.X_OK);
    } catch { issues.push('private_media_directory_required'); }
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const options = args.slice(2);
  const mediaIndex = options.indexOf('--media-dir');
  const mediaDir = mediaIndex < 0 ? undefined : options[mediaIndex + 1];
  const flags = options.filter((_, i) => i !== mediaIndex + 1 && i !== mediaIndex || mediaIndex < 0);
  if (args.length < 2 || (mediaIndex >= 0 && (!mediaDir || mediaDir.startsWith('--')))
      || flags.some(flag => flag !== '--private-ca') || flags.length > 1
      || options.length !== flags.length + (mediaIndex < 0 ? 0 : 2)) {
    console.error('Usage: preflight.mjs ENV_FILE SECRETS_DIR [--private-ca] [--media-dir PATH]');
    process.exit(2);
  }
  const issues = inspectSchoolServer(args[0], args[1], { privateCa: flags.includes('--private-ca'), mediaDir });
  console.log(JSON.stringify({ configuration_valid: issues.length === 0, issues,
    network_verified: false, deployment_started: false }, null, 2));
  if (issues.length) process.exitCode = 2;
}
