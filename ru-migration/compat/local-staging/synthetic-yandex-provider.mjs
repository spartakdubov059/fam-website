// Loopback-only OAuth fixture. Never imported by the deployed application.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function createSyntheticYandexProvider({ origin, now = Date.now }) {
  const clientId = 'synthetic-local-client';
  const redirectUri = origin + '/auth/yandex/callback';
  const accounts = Object.freeze({
    student: { subject: '900000001', label: 'Ученик' },
    admin: { subject: '900000002', label: 'Администратор' },
    newcomer: { subject: '900000003', label: 'Новый пользователь' },
    link: { subject: '987654321', label: 'Перенос тестового аккаунта' },
  });
  const codes = new Map(), tokens = new Map();
  const random = () => randomBytes(32).toString('base64url');
  function prune() {
    for (const map of [codes, tokens])
      for (const [key, entry] of map) if (entry.expires <= now()) map.delete(key);
  }
  function validRequest(params) {
    return params.get('client_id') === clientId && params.get('redirect_uri') === redirectUri
      && /^[A-Za-z0-9_-]{43}$/.test(params.get('state') || '')
      && /^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')
      && params.get('code_challenge_method') === 'S256' && params.get('response_type') === 'code';
  }
  function authorize(params, account) {
    prune();
    if (!validRequest(params) || !Object.hasOwn(accounts, account) || codes.size >= 100) return null;
    const code = random();
    codes.set(code, { subject: accounts[account].subject, challenge: params.get('code_challenge'), expires: now() + 60000 });
    return new URL('/auth/yandex/callback?' + new URLSearchParams({ code, state: params.get('state') }), origin).href;
  }
  async function fetchImpl(url, options = {}) {
    prune();
    if (url === 'https://oauth.yandex.ru/token' && options.method === 'POST' && options.body instanceof URLSearchParams) {
      const form = options.body, code = form.get('code'), entry = codes.get(code);
      codes.delete(code);
      const verifier = form.get('code_verifier') || '';
      const actual = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
      const expected = Buffer.from(entry?.challenge || '');
      if (!entry || form.get('grant_type') !== 'authorization_code' || form.get('client_id') !== clientId
          || form.get('redirect_uri') !== redirectUri || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)
          || actual.length !== expected.length || !timingSafeEqual(actual, expected) || tokens.size >= 100)
        return new Response(null, { status: 400 });
      const token = random();
      tokens.set(token, { subject: entry.subject, expires: now() + 60000 });
      return Response.json({ token_type: 'bearer', access_token: token });
    }
    if (url === 'https://login.yandex.ru/info?format=json') {
      const token = /^OAuth ([A-Za-z0-9_-]{43})$/.exec(options.headers?.authorization || '')?.[1];
      const entry = tokens.get(token);
      tokens.delete(token);
      return entry ? Response.json({ client_id: clientId, id: entry.subject,
        default_email: entry.subject + '@example.test' }) : new Response(null, { status: 401 });
    }
    throw Error('External requests are disabled in the synthetic provider');
  }
  return Object.freeze({ clientId, redirectUri, accounts, validRequest, authorize, fetchImpl });
}
