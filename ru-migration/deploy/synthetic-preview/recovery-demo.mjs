// Synthetic preview adapter only. Uses the real recovery intake and signed step-up cookie.
import { createHash, randomBytes } from 'node:crypto';
import { createAccountRecoveryRequests } from '../../app/backend/services/account-recovery-requests.mjs';
import { createStepUpCookie } from '../../app/backend/auth/step-up-cookie.mjs';

export function createPreviewRecovery({ origin, sessionId, authenticate }) {
  const tickets = new Map(), secret = randomBytes(32).toString('hex');
  const stepUpCookie = createStepUpCookie({ secret, secure: origin.startsWith('https:') });
  const identity = req => {
    const session = authenticate(req), token = sessionId(req);
    if (!session || !token) return null;
    const digest = createHash('sha256').update('synthetic:' + session.subject).digest();
    return { issuer: 'https://login.yandex.ru', subject: BigInt('0x' + digest.subarray(0, 12).toString('hex')).toString(),
      session_binding: createHash('sha256').update(token).digest('hex') };
  };
  // The adapter implements only the two operations used by the intake service.
  let tail = Promise.resolve();
  const sql = { begin(callback) {
    const run = tail.then(() => callback(async (parts, ...values) => {
      const statement = parts.join('?');
      if (statement.includes('SELECT ticket_id, status FROM fam_account_recovery_requests')) {
        const row = tickets.get(values[0]);
        return [[...(row && row.expires > Date.now() ? [row] : [])]];
      }
      if (statement.includes('UPSERT INTO fam_account_recovery_requests')) {
        for (const [k,v] of tickets) if (v.expires <= Date.now()) tickets.delete(k);
        if (!tickets.has(values[0]) && tickets.size >= 50) throw Error('preview capacity');
        tickets.set(values[0], { ticket_id: values[1], status: 'pending', expires: Date.now() + 30 * 86400000 });
        return [[]];
      }
      throw Error('unsupported synthetic query');
    }));
    tail = run.catch(() => {});
    return run;
  } };
  const intake = createAccountRecoveryRequests({ sql, authenticate: identity, stepUpCookie, origin, key: secret });
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  return async (req, res) => {
    const path = new URL(req.url, origin).pathname;
    if (path === '/api/v1/account-recovery/request') {
      const result = await intake(req); json(res, result.status, result.body); return true;
    }
    if (path !== '/preview/recovery/confirm') return false;
    const actor = identity(req);
    if (req.method !== 'POST' || req.headers.origin !== origin || !actor) {
      json(res, 403, { ok: false }); return true;
    }
    const issued = stepUpCookie.issue(actor);
    json(res, 200, { ok: true }, { 'set-cookie': issued.setCookie }); return true;
  };
}
