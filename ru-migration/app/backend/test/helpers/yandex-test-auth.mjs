import { createYandexIdAuth } from '../../auth/yandex-id.mjs';
export function createTestSessionStore() {
  const sessions = new Map();
  return {
    async register(row) { if (sessions.has(row.sid)) return false; sessions.set(row.sid, { ...row, revoked: false }); return true; },
    async isActive({ sid, issuer, subject }) {
      const row = sessions.get(sid);
      return Boolean(row && !row.revoked && row.issuer === issuer && row.subject === subject);
    },
    async revoke(sid) { const row = sessions.get(sid); if (row) row.revoked = true; return true; },
  };
}
export function createTestYandexAuth(options) {
  return createYandexIdAuth({ sessionStore: createTestSessionStore(), ...options });
}
