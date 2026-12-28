import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createYandexIdAuth } from '../app/backend/auth/yandex-id.mjs';

// Local, disposable OAuth acceptance probe. Never connects to a platform DB.
export function createLocalYandexProbe({ clientId, port = 4179, fetchImpl } = {}) {
  if (typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(clientId)
      || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error('INVALID_PROBE_CONFIGURATION');
  const origin = 'http://127.0.0.1:' + port;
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
        + '<h1>Проверка Яндекс ID</h1><p>Локальная проверка. Профиль в платформу не импортируется.</p>'
        + (identity ? '<p>Вход подтверждён.</p><form method="post" action="/auth/yandex/logout"><button>Выйти</button></form>'
          : '<p>' + (url.searchParams.has('auth_error') ? 'Вход не удался.' : 'Вход не выполнен.')
            + '</p><a href="/auth/yandex/start">Войти через Яндекс ID</a>') + '</html>');
    } catch { if (!res.headersSent) res.writeHead(503); res.end(); }
  });
  return { server, origin };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const port = Number(process.env.FAM_RU_PROBE_PORT || 4179);
    const { server, origin } = createLocalYandexProbe({ clientId: process.env.FAM_RU_YANDEX_CLIENT_ID, port });
    server.listen(port, '127.0.0.1', () => console.log('Local OAuth probe: ' + origin));
    server.on('error', () => { console.error('PROBE_LISTEN_FAILED'); process.exitCode = 1; });
  } catch { console.error('INVALID_PROBE_CONFIGURATION'); process.exitCode = 1; }
}
