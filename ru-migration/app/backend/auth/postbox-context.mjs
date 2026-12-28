import { createYandexMetadataTokenProvider } from './yandex-metadata-token.mjs';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

// A mounted token is rotated by the operator. Yandex metadata is opt-in and
// uses only the fixed workload-identity endpoint, never a request-supplied URL.
export function createPostboxContextAdapter({ tokenFile, useYandexMetadata = false,
  metadataFetch = globalThis.fetch, now = Date.now } = {}) {
  if (tokenFile !== undefined && tokenFile !== '' && (typeof tokenFile !== 'string' || !isAbsolute(tokenFile)))
    throw new TypeError('invalid_postbox_token_file');
  if (typeof useYandexMetadata !== 'boolean' || (useYandexMetadata && tokenFile)
      || (useYandexMetadata && typeof metadataFetch !== 'function') || typeof now !== 'function')
    throw new TypeError('invalid_postbox_credential_configuration');
  const validToken = value => typeof value === 'string' && /^[\x21-\x7e]{20,4096}$/.test(value);
  const metadataToken = useYandexMetadata ? createYandexMetadataTokenProvider({ metadataFetch, now }) : async () => null;
  async function readToken() {
    let file;
    try {
      file = await open(tokenFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await file.stat();
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size < 16 || stat.size > 16384) return null;
      const token = (await file.readFile('utf8')).trim();
      return validToken(token) ? token : null;
    } catch { return null; }
    finally { await file?.close().catch(() => {}); }
  }
  const withContext = handler => async (req, context = null) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname;
    const needsMail = req.method === 'POST' && [
      '/api/v1/me/step-up/email', '/api/v1/role-requests/email-verification',
      '/api/v1/profile-requests/email-verification',
    ].includes(path);
    if ((!tokenFile && !useYandexMetadata) || !needsMail || context?.token?.access_token) return handler(req, context);
    const token = useYandexMetadata ? await metadataToken() : await readToken();
    // Existing verification can still finish if the delivery credential is unavailable.
    return handler(req, token ? { ...context, token: { access_token: token } } : context);
  };
  // Configuration readiness only. A present credential does not prove that
  // the service account has permission or that mail will be delivered.
  withContext.hasCredential = async (context = null) => {
    const token = context?.token?.access_token;
    return validToken(token) || Boolean(useYandexMetadata ? await metadataToken() : tokenFile && await readToken());
  };
  return withContext;
}
