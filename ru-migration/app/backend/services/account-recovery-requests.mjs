import { createHmac, randomUUID } from 'node:crypto';

// Intake only. No legacy lookup, identity link, role change or data access.
export function createAccountRecoveryRequests({ sql, authenticate, stepUpCookie, origin, key, now = Date.now } = {}) {
  const base = new URL(origin);
  if (base.origin !== origin || (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost','127.0.0.1'].includes(base.hostname)))
      || typeof sql?.begin !== 'function' || typeof authenticate !== 'function' || typeof stepUpCookie?.read !== 'function'
      || typeof key !== 'string' || Buffer.byteLength(key) < 32) throw new TypeError('invalid recovery configuration');
  const response = (status, body) => ({ status, body });
  return async req => {
    if (!['GET','POST'].includes(req.method)) return response(405, { ok: false });
    if (req.method === 'POST' && req.headers?.origin !== origin) return response(403, { ok: false });
    try {
      const identity = await authenticate(req);
      const confirmed = identity && stepUpCookie.read(req, identity);
      const seconds = Math.floor(now() / 1000);
      if (identity?.issuer !== 'https://login.yandex.ru' || !/^\d{1,40}$/.test(identity?.subject || '')
          || !Number.isSafeInteger(confirmed) || !Number.isSafeInteger(seconds) || confirmed > seconds || seconds - confirmed > 600)
        return response(401, { ok: false, error: 'fresh_confirmation_required' });
      const requester = createHmac('sha256', key).update('fam-ru-recovery-v1\0' + identity.issuer + '\0' + identity.subject).digest('hex');
      const result = await sql.begin(async tx => {
        const [rows] = await tx`SELECT ticket_id, status FROM fam_account_recovery_requests
          WHERE requester_key=${requester} AND expires_at > CurrentUtcTimestamp() LIMIT 1;`;
        if (!Array.isArray(rows) || rows.length > 1) throw Error('invalid recovery response');
        if (rows.length) return rows[0];
        if (req.method === 'GET') return null;
        const ticket = randomUUID();
        await tx`UPSERT INTO fam_account_recovery_requests (requester_key,ticket_id,status,created_at,expires_at)
          VALUES (${requester},${ticket},'pending',CurrentUtcTimestamp(),Unwrap(CurrentUtcTimestamp()+Interval('P30D')));`;
        return { ticket_id: ticket, status: 'pending' };
      });
      if (result && (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(result.ticket_id)
          || result.status !== 'pending')) throw Error('invalid recovery ticket');
      return response(200, { ok: true, ticket: result ? result.ticket_id : null, status: result?.status ?? null });
    } catch { return response(503, { ok: false, error: 'recovery_unavailable' }); }
  };
}
