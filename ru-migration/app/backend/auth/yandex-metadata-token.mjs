// Fixed Yandex workload-identity endpoint. Tokens stay in memory and are never logged.
export function createYandexMetadataTokenProvider({ metadataFetch = globalThis.fetch, now = Date.now } = {}) {
  if (typeof metadataFetch !== 'function' || typeof now !== 'function') throw new TypeError('invalid_metadata_configuration');
  const validToken = value => typeof value === 'string' && /^[\x21-\x7e]{20,4096}$/.test(value);
  let cached = null, inFlight = null, retryAfter = 0;
  async function metadataToken() {
    if (cached && now() < cached.until) return cached.token;
    if (now() < retryAfter) return null;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const response = await metadataFetch('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token', {
          headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', signal: AbortSignal.timeout(2000),
        });
        if (!response.ok) return null;
        const body = await response.json();
        if (!validToken(body?.access_token) || !Number.isSafeInteger(body.expires_in) || body.expires_in <= 60) return null;
        cached = { token: body.access_token, until: now() + Math.min(body.expires_in - 60, 300) * 1000 };
        return cached.token;
      } catch { return null; }
    })();
    try {
      const token = await inFlight;
      if (!token) retryAfter = now() + 5000;
      return token;
    } finally { inFlight = null; }
  }
  return metadataToken;
}
