// Explicitly injected only. No live source or HTTP route is enabled by default.
export function createLegacyLinkHttp({ origin, issuer, linker } = {}) {
  let base;
  try { base = new URL(origin); } catch { throw new TypeError('trusted origin required'); }
  if (base.origin !== origin || (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(base.hostname)))
      || typeof issuer?.issue !== 'function' || typeof linker?.link !== 'function') {
    throw new TypeError('trusted origin and link services required');
  }
  return async function handle(req) {
    const path = new URL(req.url || '/', origin).pathname;
    if (req.method !== 'POST' || !['/api/v1/account-link/challenge', '/api/v1/account-link/confirm'].includes(path)) {
      return { status: 404, body: { ok: false, error: 'not_found' } };
    }
    // Cookie-authenticated mutations require the exact configured origin.
    if (req.headers?.origin !== origin) return { status: 403, body: { ok: false, error: 'invalid_origin' } };
    if (req.headers?.['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return { status: 415, body: { ok: false, error: 'json_required' } };
    }
    let input;
    try {
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk); size += bytes.length;
        if (size > 12_288) return { status: 413, body: { ok: false, error: 'request_too_large' } };
        chunks.push(bytes);
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { return { status: 400, body: { ok: false, error: 'invalid_json' } }; }
    try {
      const result = path.endsWith('/challenge') ? await issuer.issue(input, req) : await linker.link(input, req);
      if (!result?.ok) return { status: 403, body: { ok: false, error: 'link_unavailable' } };
      return { status: 200, body: path.endsWith('/challenge')
        ? { ok: true, challengeId: result.challengeId } : { ok: true } };
    } catch { return { status: 503, body: { ok: false, error: 'link_unavailable' } }; }
  };
}
