import { createHmac, randomBytes, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';

const YANDEX_ISSUER = 'https://login.yandex.ru';
const AUTHORIZATION_ENDPOINT = 'https://oauth.yandex.ru/authorize';
const TOKEN_ENDPOINT = 'https://oauth.yandex.ru/token';
const USERINFO_ENDPOINT = 'https://login.yandex.ru/info?format=json';
const SESSION_COOKIE = 'fam_ru_session';
const STATE_COOKIE = 'fam_ru_oauth_state';
const SESSION_SECONDS = 60 * 60;
const STATE_SECONDS = 10 * 60;

function sign(value, secret) {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function encodeSigned(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

function decodeSigned(value, secret, nowSeconds) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const [body, signature, extra] = value.split('.');
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(body, secret));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return payload && Number.isInteger(payload.exp) && payload.exp > nowSeconds ? payload : null;
  } catch { return null; }
}

// The PKCE verifier must remain confidential even if the state cookie is
// inspected. Authenticate and encrypt the entire short-lived OAuth state.
function stateKey(secret) {
  return createHash('sha256').update('fam-ru-yandex-oauth-state-v1\0').update(secret).digest();
}

function sealState(payload, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', stateKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return ['v1', ...[iv, ciphertext, cipher.getAuthTag()].map(part => part.toString('base64url'))].join('.');
}

function openState(value, secret, nowSeconds) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const [version, ivPart, bodyPart, tagPart, extra] = value.split('.');
  if (version !== 'v1' || !ivPart || !bodyPart || !tagPart || extra !== undefined) return null;
  try {
    const iv = Buffer.from(ivPart, 'base64url'), body = Buffer.from(bodyPart, 'base64url'), tag = Buffer.from(tagPart, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || body.length > 1024) return null;
    const decipher = createDecipheriv('aes-256-gcm', stateKey(secret), iv);
    decipher.setAuthTag(tag);
    const payload = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8'));
    if (payload?.kind !== 'oauth_state' || !Number.isSafeInteger(payload.exp) || payload.exp <= nowSeconds
        || !/^[A-Za-z0-9_-]{43}$/.test(payload.state || '') || !/^[A-Za-z0-9_-]{43}$/.test(payload.verifier || '')) return null;
    return payload;
  } catch { return null; }
}

function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

function emailKey(secret) {
  return createHash('sha256').update('fam-ru-yandex-session-email\0').update(secret).digest();
}

function encryptEmail(value, secret) {
  if (!validEmail(value)) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', emailKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64url')).join('.');
}

function decryptEmail(value, secret) {
  if (typeof value !== 'string' || value.length > 768) return null;
  const [ivPart, tagPart, bodyPart, extra] = value.split('.');
  if (!ivPart || !tagPart || !bodyPart || extra !== undefined) return null;
  try {
    const iv = Buffer.from(ivPart, 'base64url');
    const tag = Buffer.from(tagPart, 'base64url');
    const body = Buffer.from(bodyPart, 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || body.length > 254) return null;
    const decipher = createDecipheriv('aes-256-gcm', emailKey(secret), iv);
    decipher.setAuthTag(tag);
    const email = Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    return validEmail(email) ? email : null;
  } catch { return null; }
}

function getCookie(req, name) {
  const raw = req.headers?.cookie;
  if (typeof raw !== 'string' || raw.length > 8192) return null;
  for (const item of raw.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(item.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

function cookie(name, value, { path, maxAge, secure }) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function createYandexIdAuth({ clientId, redirectUri, sessionSecret, sessionStore, fetchImpl = globalThis.fetch, now = Date.now, includeEmail = true }) {
  if (typeof clientId !== 'string' || !clientId.trim() || typeof redirectUri !== 'string'
      || typeof sessionSecret !== 'string' || Buffer.byteLength(sessionSecret) < 32 || typeof fetchImpl !== 'function'
      || typeof includeEmail !== 'boolean'
      || !['register', 'isActive', 'revoke'].every(method => typeof sessionStore?.[method] === 'function')) {
    throw new TypeError('complete Yandex ID auth configuration is required');
  }
  const callback = new URL(redirectUri);
  if (callback.pathname !== '/auth/yandex/callback' || callback.search || callback.hash || callback.username || callback.password) {
    throw new TypeError('Yandex ID redirect URI must use the /auth/yandex/callback path');
  }
  if (callback.protocol !== 'https:' && !(callback.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname))) {
    throw new TypeError('Yandex ID redirect URI must use HTTPS outside localhost');
  }
  const secure = callback.protocol === 'https:';
  // __Host- cookies reject Domain attributes, preventing sibling subdomains
  // from planting a higher-precedence cookie with the same session name.
  const sessionCookieName = secure ? '__Host-fam_ru_session' : SESSION_COOKIE;
  // A sibling subdomain must not be able to plant an OAuth state cookie.
  const stateCookieName = secure ? '__Host-fam_ru_oauth_state' : STATE_COOKIE;
  const stateCookiePath = secure ? '/' : callback.pathname;
  const secret = Buffer.from(sessionSecret);
  const nowSeconds = () => Math.floor(now() / 1000);

  async function handle(req) {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/auth/yandex/logout') {
      if (req.headers?.origin !== callback.origin) {
        return { status: 403, headers: { 'cache-control': 'no-store' }, body: { ok: false, error: 'invalid_origin' } };
      }
      const session = decodeSigned(getCookie(req, sessionCookieName), secret, nowSeconds());
      if (session?.kind === 'session' && typeof session.sid === 'string') {
        try {
          if (await sessionStore.revoke(session.sid) !== true) throw new Error('revocation_failed');
        } catch {
          return { status: 503, headers: { 'cache-control': 'no-store' }, body: { ok: false, error: 'logout_unavailable' } };
        }
      }
      return { status: 204, headers: { 'set-cookie': cookie(sessionCookieName, '', { path: '/', maxAge: 0, secure }), 'cache-control': 'no-store' }, body: null };
    }
    if (req.method === 'GET' && url.pathname === '/auth/yandex/start') {
      const linkChallenge=url.searchParams.get('link_challenge');
      if(linkChallenge!==null&&!/^[a-f0-9]{64}$/.test(linkChallenge))
        return {status:400,headers:{'cache-control':'no-store'},body:{ok:false,error:'invalid_link_challenge'}};
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const nowValue = nowSeconds();
      // force_confirm requests OAuth consent; it does not prove fresh user authentication.
      // This consent-only step never writes an authentication timestamp to the session.
      const consentRefresh = url.searchParams.get('reauth') === '1'||linkChallenge!==null;
      const stateToken = sealState({ kind: 'oauth_state', state, verifier, exp: nowValue + STATE_SECONDS,
        ...(linkChallenge?{linkChallenge}: {}) }, secret);
      const authorize = new URL(AUTHORIZATION_ENDPOINT);
      authorize.search = new URLSearchParams({
        response_type: 'code', client_id: clientId, redirect_uri: callback.toString(),
        scope: includeEmail ? 'login:info login:email' : 'login:info', state, code_challenge: challenge, code_challenge_method: 'S256',
        ...(consentRefresh ? { force_confirm: 'yes' } : {}),
      }).toString();
      return { status: 302, headers: {
        location: authorize.toString(),
        'set-cookie': cookie(stateCookieName, stateToken, { path: stateCookiePath, maxAge: STATE_SECONDS, secure }),
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      }, body: null };
    }
    if (req.method === 'GET' && url.pathname === callback.pathname) {
      const stateToken = openState(getCookie(req, stateCookieName), secret, nowSeconds());
      const returnedState = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const clearState = cookie(stateCookieName, '', { path: stateCookiePath, maxAge: 0, secure });
      if (!stateToken || stateToken.kind !== 'oauth_state' || !returnedState || !code || code.length > 2048
          || returnedState !== stateToken.state) {
        return { status: 303, headers: { location: '/?auth_error=authorization_failed', 'set-cookie': clearState, 'cache-control': 'no-store' }, body: null };
      }
      try {
        const tokenResponse = await fetchImpl(TOKEN_ENDPOINT, {
          method: 'POST', redirect: 'error', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback.toString(), code_verifier: stateToken.verifier }),
          signal: AbortSignal.timeout(5000),
        });
        if (!tokenResponse.ok) throw new Error('token_exchange_failed');
        const tokens = await tokenResponse.json();
        if (typeof tokens?.access_token !== 'string' || !tokens.access_token || tokens.token_type?.toLowerCase() !== 'bearer') throw new Error('invalid_token_response');
        const profileResponse = await fetchImpl(USERINFO_ENDPOINT, {
          redirect: 'error', headers: { accept: 'application/json', authorization: `OAuth ${tokens.access_token}` },
          signal: AbortSignal.timeout(5000),
        });
        if (!profileResponse.ok) throw new Error('userinfo_failed');
        const profile = await profileResponse.json();
        if (profile?.client_id !== clientId || typeof profile.id !== 'string' || !/^\d{1,40}$/.test(profile.id)) throw new Error('invalid_yandex_profile');
        const issued = nowSeconds();
        const sid = randomBytes(32).toString('hex');
        if (await sessionStore.register({ sid, issuer: YANDEX_ISSUER, subject: profile.id,
          expiresAt: issued + SESSION_SECONDS }) !== true) throw new Error('session_registration_failed');
        const email = includeEmail ? encryptEmail(profile.default_email || profile.email, secret) : null;
        const session = encodeSigned({ kind: 'session', sid, iss: YANDEX_ISSUER, sub: profile.id,
          ...(stateToken.linkChallenge?{linkChallenge:stateToken.linkChallenge}:{}),
          ...(email ? { email } : {}), iat: issued, exp: issued + SESSION_SECONDS }, secret);
        return { status: 303, headers: {
          location: '/',
          'set-cookie': [clearState, cookie(sessionCookieName, session, { path: '/', maxAge: SESSION_SECONDS, secure })],
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        }, body: null };
      } catch {
        return { status: 303, headers: { location: '/?auth_error=authorization_failed', 'set-cookie': clearState, 'cache-control': 'no-store' }, body: null };
      }
    }
    return { status: 404, headers: { 'cache-control': 'no-store' }, body: { ok: false, error: 'not_found' } };
  }

  async function authenticate(req) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers?.origin !== callback.origin) return null;
    const session = decodeSigned(getCookie(req, sessionCookieName), secret, nowSeconds());
    if (!session || session.kind !== 'session' || session.iss !== YANDEX_ISSUER || typeof session.sub !== 'string'
        || typeof session.sid !== 'string' || !/^[0-9a-f]{64}$/.test(session.sid)
        || !/^\d{1,40}$/.test(session.sub) || !Number.isInteger(session.iat) || session.iat > nowSeconds()) return null;
    try {
      if (await sessionStore.isActive({ sid: session.sid, issuer: session.iss, subject: session.sub }) !== true) return null;
    } catch { return null; }
    const email = decryptEmail(session.email, secret);
    if(session.linkChallenge!==undefined&&typeof session.linkChallenge!=='string')return null;
    if(session.linkChallenge!==undefined&&!/^[a-f0-9]{64}$/.test(session.linkChallenge))return null;
    const sessionBinding = createHash('sha256').update('fam-ru-step-up-session\0').update(session.sid).digest('hex');
    return { issuer: YANDEX_ISSUER, subject: session.sub, session_binding: sessionBinding, ...(email ? { email } : {}),
      ...(session.linkChallenge?{link_challenge:session.linkChallenge}:{}),authenticated_at: null, session_issued_at: session.iat };
  }

  return Object.freeze({ handle, authenticate });
}
