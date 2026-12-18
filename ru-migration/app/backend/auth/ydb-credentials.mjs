import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { CredentialsProvider } from '@ydbjs/auth';
import { MetadataCredentialsProvider } from '@ydbjs/auth/metadata';

// Local containers advertise their internal port during discovery. An
// explicit loopback-only opt-in keeps separate rehearsals on their own port.
export function getYdbDiscoveryOptions(env = {}) {
  const flag = env.FAM_RU_YDB_LOCAL_NO_DISCOVERY;
  if (flag === undefined || flag === '' || flag === '0') return {};
  if (flag !== '1') throw new Error('invalid_ydb_discovery_configuration');
  let url;
  try { url = new URL(env.FAM_RU_DATABASE_URL); } catch { throw new Error('invalid_ydb_discovery_configuration'); }
  if (url.protocol !== 'grpc:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/local'
      || url.username || url.password || url.search || url.hash)
    throw new Error('local_ydb_discovery_requires_loopback');
  return { 'ydb.sdk.enable_discovery': false };
}

// Optional mounted, rotated IAM token for a runtime outside Yandex Cloud.
// The token is read afresh when requested and never logged or placed in an image.
export function createYdbCredentials(env = {}) {
  const file = env.FAM_RU_YDB_IAM_TOKEN_FILE;
  if (!file) return new MetadataCredentialsProvider(env.FAM_RU_YDB_METADATA_URL
    ? { endpoint: env.FAM_RU_YDB_METADATA_URL, flavor: 'Google' } : {});
  if (typeof file !== 'string' || !isAbsolute(file) || env.FAM_RU_YDB_METADATA_URL)
    throw new Error('invalid_ydb_credentials_configuration');
  class RotatingFileCredentialsProvider extends CredentialsProvider {
    async getToken() {
      let handle;
      try {
        handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        const info = await handle.stat();
        if (!info.isFile() || (info.mode & 0o077) !== 0 || info.size < 1 || info.size > 16384)
          throw new Error();
        const token = (await handle.readFile('utf8')).trim();
        if (!/^[\x21-\x7e]{16,16384}$/.test(token)) throw new Error();
        return token;
      } catch { throw new Error('ydb_iam_token_unavailable'); }
      finally { await handle?.close(); }
    }
  }
  return Object.freeze(new RotatingFileCredentialsProvider());
}
