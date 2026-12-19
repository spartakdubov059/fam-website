// Session identifiers are random, server-generated and never accepted from a browser as new sessions.
export function createYdbSessionStore(sql) {
  if (typeof sql !== 'function') throw new TypeError('session database required');
  const validSid = sid => typeof sid === 'string' && /^[a-f0-9]{64}$/.test(sid);
  const rows = result => {
    if (!Array.isArray(result?.[0])) throw new Error('invalid_session_query');
    return result[0];
  };
  return Object.freeze({
    async register({ sid, issuer, subject, expiresAt }) {
      if (!validSid(sid) || issuer !== 'https://login.yandex.ru' || !/^\d{1,40}$/.test(subject)
          || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) return false;
      const expiry = new Date(expiresAt * 1000).toISOString();
      await sql`INSERT INTO fam_auth_sessions (sid,issuer,subject,expires_at,revoked)
        VALUES (${sid},${issuer},${subject},Unwrap(CAST(${expiry} AS Timestamp)),false);`;
      return true;
    },
    async isActive({ sid, issuer, subject }) {
      if (!validSid(sid)) return false;
      const found = rows(await sql`SELECT sid FROM fam_auth_sessions WHERE sid=${sid}
        AND issuer=${issuer} AND subject=${subject} AND revoked=false AND expires_at>CurrentUtcTimestamp() LIMIT 1;`);
      return found.length === 1;
    },
    async revoke(sid) {
      if (!validSid(sid)) return false;
      await sql`UPDATE fam_auth_sessions SET revoked=true WHERE sid=${sid};`;
      return true;
    },
  });
}
