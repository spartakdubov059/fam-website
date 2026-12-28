import { createServer } from 'node:http';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { createYandexIdAuth } from '../../app/backend/auth/yandex-id.mjs';

// Disposable OAuth acceptance probe. Never connects to a platform DB.
function createProbe({ clientId, origin, accessToken, fetchImpl } = {}) {
  if (typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(clientId))
    throw Error('INVALID_PROBE_CONFIGURATION');
  const secure = origin.startsWith('https:');
  const expected = accessToken ? createHash('sha256').update('demo:' + accessToken).digest() : null;
  const sessions = new Map();
  const store = {
    async register(record) {
      const now = Math.floor(Date.now() / 1000);
      for (const [sid, value] of sessions) if (value.expiresAt <= now) sessions.delete(sid);
      if (sessions.size >= 16 || sessions.has(record.sid)) return false;
      sessions.set(record.sid, { ...record }); return true;
    },
    async isActive({ sid, issuer, subject }) {
      const entry = sessions.get(sid);
      return !!entry && entry.issuer === issuer && entry.subject === subject
        && entry.expiresAt > Math.floor(Date.now() / 1000);
    },
    async revoke(sid) { sessions.delete(sid); return true; },
  };
  const auth = createYandexIdAuth({ clientId, redirectUri: origin + '/auth/yandex/callback',
    sessionSecret: randomBytes(32).toString('base64url'), sessionStore: store, ...(fetchImpl ? { fetchImpl } : {}) });
  const server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    try {
      if (secure) res.setHeader('strict-transport-security', 'max-age=31536000');
      if (expected) {
        const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(req.headers.authorization || '');
        const decoded = match ? Buffer.from(match[1], 'base64') : Buffer.alloc(0);
        const actual = createHash('sha256').update(decoded).digest();
        if (!match || decoded.toString('base64') !== match[1] || !timingSafeEqual(actual, expected)) {
          res.writeHead(401, { 'www-authenticate': 'Basic realm="OAuth test probe"' }); return res.end();
        }
      }
      if (req.headers.host !== new URL(origin).host) { res.writeHead(403); return res.end(); }
      const url = new URL(req.url, origin);
      const returnNavigation = req.method === 'GET' && url.pathname === '/'
        && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
      if (url.origin !== origin || (req.headers['sec-fetch-site'] === 'cross-site'
          && url.pathname !== '/auth/yandex/callback' && !returnNavigation)) { res.writeHead(403); return res.end(); }
      if (['/auth/yandex/start', '/auth/yandex/callback', '/auth/yandex/logout'].includes(url.pathname)) {
        const result = await auth.handle(req);
        res.writeHead(result.status, result.headers);
        return res.end(result.body === null ? undefined : JSON.stringify(result.body));
      }
      if (req.method !== 'GET' || url.pathname !== '/') { res.writeHead(404); return res.end(); }
      const identity = await auth.authenticate(req);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        + '<h1>Проверка Яндекс ID</h1><p>Изолированная проверка. Профиль в платформу не импортируется.</p>'
        + (identity ? '<p>Вход подтверждён.</p><form method="post" action="/auth/yandex/logout"><button>Выйти</button></form>'
          : '<p>' + (url.searchParams.has('auth_error') ? 'Вход не удался.' : 'Вход не выполнен.')
            + '</p><a href="/auth/yandex/start">Войти через Яндекс ID</a>') + '</html>');
    } catch { if (!res.headersSent) res.writeHead(503); res.end(); }
  });
  return { server, origin };
}

export function createLocalYandexProbe({ clientId, port = 4179, fetchImpl } = {}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('INVALID_PROBE_CONFIGURATION');
  return createProbe({ clientId, origin: 'http://127.0.0.1:' + port, fetchImpl });
}

// Explicitly opt-in, behind a trusted TLS proxy. This probe cannot create or link
// platform accounts. Hosting and real OAuth use require separate approval.
export function createHostedYandexProbe({ clientId, origin, accessToken, trustedTlsProxy, fetchImpl } = {}) {
  let url;
  try { url = new URL(origin); } catch { throw Error('INVALID_PROBE_CONFIGURATION'); }
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password
      || trustedTlsProxy !== true || typeof accessToken !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(accessToken))
    throw Error('INVALID_PROBE_CONFIGURATION');
  return createProbe({ clientId, origin, accessToken, fetchImpl });
}
