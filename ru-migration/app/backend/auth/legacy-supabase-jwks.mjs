// Explicitly configured, read-only public-key resolver. Never sends a user token.
// Not connected to the application runtime. The issuer is operator configuration.
export function createLegacySupabaseJwksResolver({ issuer, fetchImpl, now = Date.now } = {}) {
  let base;
  try { base = new URL(issuer); } catch { throw new TypeError('invalid issuer'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash
      || base.pathname !== '/auth/v1' || base.href !== issuer || typeof fetchImpl !== 'function' || typeof now !== 'function') {
    throw new TypeError('explicit trusted issuer and fetch adapter required');
  }
  const endpoint = `${issuer}/.well-known/jwks.json`;
  let keys = new Map(), fetchedAt = null, attemptedAt = null, pending = null;
  const validTime = value => Number.isSafeInteger(value) && value >= 0;
  async function refresh() {
    const response = await fetchImpl(endpoint, { method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    if (!response.ok || !response.body?.[Symbol.asyncIterator]) throw new Error('JWKS unavailable');
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 64 * 1024) throw new Error('JWKS too large');
      chunks.push(Buffer.from(chunk));
    }
    const document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!Array.isArray(document?.keys) || document.keys.length < 1 || document.keys.length > 32) throw new Error('invalid JWKS');
    const next = new Map();
    for (const key of document.keys) {
      if (!key || typeof key.kid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(key.kid) || next.has(key.kid)
          || Object.hasOwn(key, 'd') || (key.use && key.use !== 'sig')
          || !['RS256', 'ES256'].includes(key.alg) || (key.alg === 'RS256' ? key.kty !== 'RSA' : key.kty !== 'EC' || key.crv !== 'P-256')) {
        throw new Error('invalid signing key');
      }
      next.set(key.kid, Object.freeze({ ...key }));
    }
    keys = next; fetchedAt = now();
    if (!validTime(fetchedAt)) { keys = new Map(); fetchedAt = null; throw new Error('invalid clock'); }
  }
  return async function resolveTrustedKey(kid, algorithm) {
    if (typeof kid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(kid) || !['RS256', 'ES256'].includes(algorithm)) return null;
    try {
      const time = now();
      if (!validTime(time) || (fetchedAt !== null && time < fetchedAt) || (attemptedAt !== null && time < attemptedAt)) return null;
      const cached = keys.get(kid);
      if (cached?.alg === algorithm && fetchedAt !== null && time - fetchedAt < 300000) return cached;
      // Bound refreshes for unknown key IDs and upstream failures.
      if (!pending && (attemptedAt === null || time - attemptedAt >= 30000)) {
        attemptedAt = time;
        pending = refresh().finally(() => { pending = null; });
      }
      if (!pending) return null;
      await pending;
      const refreshed = keys.get(kid);
      return refreshed?.alg === algorithm ? refreshed : null;
    } catch { return null; }
  };
}
