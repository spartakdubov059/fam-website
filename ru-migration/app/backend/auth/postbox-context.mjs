import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

// Optional credential for a separately managed container. Never fetch or
// refresh credentials here. The operator rotates the private mounted file.
export function createPostboxContextAdapter({ tokenFile } = {}) {
  if (tokenFile !== undefined && tokenFile !== '' && (typeof tokenFile !== 'string' || !isAbsolute(tokenFile)))
    throw new TypeError('invalid_postbox_token_file');
  async function readToken() {
    let file;
    try {
      file = await open(tokenFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await file.stat();
      if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size < 16 || stat.size > 16384) return null;
      const token = (await file.readFile('utf8')).trim();
      return /^[\x21-\x7e]{16,16384}$/.test(token) ? token : null;
    } catch { return null; }
    finally { await file?.close().catch(() => {}); }
  }
  const withContext = handler => async (req, context = null) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname;
    const needsMail = req.method === 'POST' && [
      '/api/v1/me/step-up/email', '/api/v1/role-requests/email-verification',
      '/api/v1/profile-requests/email-verification',
    ].includes(path);
    if (!tokenFile || !needsMail || context?.token?.access_token) return handler(req, context);
    const token = await readToken();
    // Existing verification can still finish if the delivery credential is unavailable.
    return handler(req, token ? { ...context, token: { access_token: token } } : context);
  };
  // Configuration readiness only. A present credential does not prove that
  // the service account has permission or that mail will be delivered.
  withContext.hasCredential = async (context = null) => {
    const token = context?.token?.access_token;
    return (typeof token === 'string' && token.length >= 20 && token.length <= 4096)
      || Boolean(tokenFile && await readToken());
  };
  return withContext;
}
