// Opt-in only. A verified Yandex identity receives a new disposable preview
// account. It never links to an existing platform or legacy account.
import { createHmac } from 'node:crypto';
import { createYandexIdAuth } from '../../app/backend/auth/yandex-id.mjs';

export function createPreviewYandexBridge({ origin, clientId, sessionSecret, fetchImpl } = {}) {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))
      || typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)
      || typeof sessionSecret !== 'string' || Buffer.byteLength(sessionSecret) < 32)
    throw Error('INVALID_PREVIEW_YANDEX_CONFIG');
  const records = new Map();
  const store = {
    async register(row) {
      const now = Math.floor(Date.now() / 1000);
      for (const [sid, value] of records) if (value.expiresAt <= now) records.delete(sid);
      if (records.size >= 100 || records.has(row.sid)) return false;
      records.set(row.sid, { ...row }); return true;
    },
    async isActive({ sid, issuer, subject }) {
      const row = records.get(sid);
      return !!row && row.issuer === issuer && row.subject === subject && row.expiresAt > Math.floor(Date.now()/1000);
    },
    async revoke(sid) { records.delete(sid); return true; },
  };
  const auth = createYandexIdAuth({ clientId, redirectUri: origin + '/auth/yandex/callback',
    sessionSecret, sessionStore: store, includeEmail: false, ...(fetchImpl ? { fetchImpl } : {}) });
  const accountKey = identity => identity?.issuer === 'https://login.yandex.ru'
    && /^\d{1,40}$/.test(identity.subject || '')
    ? createHmac('sha256', sessionSecret).update('preview-yandex-account\0').update(identity.subject).digest('hex') : null;
  return {
    async verify(req) { return accountKey(await auth.authenticate(req)); },
    async start(req) { return auth.handle({ method:'GET', url:'/auth/yandex/start', headers:req.headers }); },
    async callback(req) {
      const response = await auth.handle(req);
      const cookies = response.headers?.['set-cookie'];
      if (response.status !== 303 || response.headers?.location !== '/' || !Array.isArray(cookies))
        return { response, key:null };
      const session = cookies.find(value => /^(?:__Host-)?fam_ru_session=/.test(value));
      const key = session ? accountKey(await auth.authenticate({
        method:'GET', headers:{ cookie:session.split(';')[0] },
      })) : null;
      return { response, key };
    },
    async logout(req) { return auth.handle(req); },
  };
}
