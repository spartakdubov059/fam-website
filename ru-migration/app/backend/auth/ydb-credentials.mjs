import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { CredentialsProvider } from '@ydbjs/auth';
import { MetadataCredentialsProvider } from '@ydbjs/auth/metadata';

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
