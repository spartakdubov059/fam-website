// Isolated demonstration. No external identity provider or real credentials.
import { randomBytes, randomInt, generateKeyPairSync, sign, createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createLegacySupabaseLinkProofVerifier } from '../../app/backend/auth/legacy-supabase-link-proof.mjs';
import { createYandexLinkProofVerifier } from '../../app/backend/auth/yandex-link-proof.mjs';
import { createLegacyAccountLinkService } from '../../app/backend/services/legacy-account-link.mjs';
import { createLegacyLinkChallengeIssuer } from '../../app/backend/services/legacy-link-challenge.mjs';
import { createLegacyLinkHttp } from '../../app/backend/services/legacy-link-http.mjs';

export const syntheticLegacyId = 'edededed-eded-4ded-8ded-edededed4444';

export function createSyntheticLink({ origin, onLinked, now = Date.now }) {
  const issuer = 'https://synthetic.example.test/auth/v1', subject = '987654321';
  const version = createHash('sha256').update('fictional-profile-v1').digest('hex');
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'ES256', use: 'sig' };
  const sessions = new Map(), challenges = new Map();
  let linked = false;
  const seconds = () => Math.floor(now() / 1000);
  const cookie = (req, name) => new RegExp('(?:^|;\\s*)' + name + '=([a-f0-9]{64})(?:;|$)').exec(req.headers.cookie || '')?.[1];
  const session = req => {
    const s = sessions.get(cookie(req, 'volna_link'));
    return s && s.expires > now() ? s : null;
  };
  const authenticate = req => {
    const s = session(req);
    return s?.confirmedAt ? { issuer: 'https://login.yandex.ru', subject,
      step_up_confirmed_at: s.confirmedAt, ...(s.challengeId ? { link_challenge: s.challengeId } : {}) } : null;
  };
  const repository = {
    async issueProofChallenge({ challengeId, legacyUserId, issuer, subject: target }) {
      if (linked || legacyUserId !== syntheticLegacyId || issuer !== 'https://login.yandex.ru' || target !== subject
        || [...challenges.values()].some(c => !c.consumed && c.expiresAtSeconds > seconds())) return null;
      const issuedAtSeconds = seconds();
      challenges.set(challengeId, { challengeId, userId: syntheticLegacyId, profileVersion: version,
        issuedAtSeconds, expiresAtSeconds: issuedAtSeconds + 300, consumed: false });
      return { ok: true, code: 'CHALLENGE_ISSUED' };
    },
    async readProofChallenge(id) { return challenges.get(id) || null; },
    async linkVerifiedAccount(input) {
      const c = challenges.get(input.challengeId);
      if (linked || !c || c.consumed || c.expiresAtSeconds <= seconds() || input.legacyUserId !== c.userId
        || input.profileVersion !== version || input.issuer !== 'https://login.yandex.ru' || input.subject !== subject) return null;
      c.consumed = true; linked = true; onLinked(syntheticLegacyId);
      return { ok: true, code: 'LINKED' };
    }
  };
  const verifyLegacyProof = createLegacySupabaseLinkProofVerifier({ issuer, now,
    resolveTrustedKey: async kid => kid === jwk.kid ? jwk : null, readChallenge: repository.readProofChallenge,
    readAuthStatus: async id => id === syntheticLegacyId ? { deletedAt: null, bannedUntil: null,
      isAnonymous: false, checkedAt: seconds() } : null });
  const linker = createLegacyAccountLinkService({ repository, verifyLegacyProof, now,
    verifyYandexProof: createYandexLinkProofVerifier({ authenticate, now }) });
  const api = createLegacyLinkHttp({ origin, linker, issuer: createLegacyLinkChallengeIssuer({
    authenticateTarget: authenticate, repository, now }) });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const equal = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b)
    && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  async function handle(req, res) {
    const path = new URL(req.url, origin).pathname;
    const json = (status, data, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'GET' && ['/preview/link', '/preview/link.js'].includes(path)) {
      const js = path.endsWith('.js');
      const body = await readFile(new URL(js ? './synthetic-link-ui.js' : './synthetic-link.html', import.meta.url));
      res.writeHead(200, { 'content-type': js ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
        'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'" });
      res.end(body); return true;
    }
    if (!path.startsWith('/preview/link/') && !['/api/v1/account-link/challenge','/api/v1/account-link/confirm'].includes(path)) return false;
    if (req.method !== 'POST' || req.headers.origin !== origin) { json(403, { ok: false }); return true; }
    if (path.startsWith('/api/')) {
      const result = await api(req); json(result.status, result.body); return true;
    }
    let input;
    try {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 1024) throw Error(); }
      input = JSON.parse(body);
    } catch { json(400, { ok: false }); return true; }
    if (path === '/preview/link/login') {
      for (const [k,v] of sessions) if (v.expires <= now()) sessions.delete(k);
      if (sessions.size >= 50) { json(503, { ok: false }); return true; }
      sessions.delete(cookie(req, 'volna_link'));
      const token = randomBytes(32).toString('hex');
      sessions.set(token, { expires: now() + 300000, code: String(randomInt(100000,1000000)), attempts: 0 });
      json(200, { ok: true }, { 'set-cookie': 'volna_link=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=300' + (origin.startsWith('https:') ? '; Secure' : '') });
      return true;
    }
    const s = session(req);
    if (!s) { json(403, { ok: false }); return true; }
    if (path === '/preview/link/mail') { json(200, { ok: true, code: s.code }); return true; }
    if (path === '/preview/link/step-up') {
      if (s.attempts++ >= 5 || !equal(input?.code, s.code)) { json(403, { ok: false }); return true; }
      s.confirmedAt = seconds(); json(200, { ok: true }); return true;
    }
    const c = challenges.get(input?.challengeId);
    if (!s.confirmedAt || seconds() - s.confirmedAt > 300 || !c || c.consumed || c.expiresAtSeconds <= seconds()) {
      json(403, { ok: false }); return true;
    }
    if (path === '/preview/link/authorize') {
      if (input.consent !== true) { json(403, { ok: false }); return true; }
      s.challengeId = input.challengeId; json(200, { ok: true }); return true;
    }
    if (path === '/preview/link/source-proof') {
      if (s.challengeId !== input.challengeId || !equal(input.password, 'synthetic-only')) { json(403, { ok: false }); return true; }
      const t = seconds();
      const payload = encode({ alg: 'ES256', kid: jwk.kid, typ: 'JWT' }) + '.' + encode({ iss: issuer, aud: 'authenticated',
        role: 'authenticated', is_anonymous: false, sub: syntheticLegacyId, session_id: '55555555-5555-4555-8555-555555555555',
        iat: t, exp: t + 300, amr: [{ method: 'password', timestamp: t }] });
      const proof = payload + '.' + sign('sha256', Buffer.from(payload), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      json(200, { ok: true, proof }); return true;
    }
    json(404, { ok: false }); return true;
  }
  return { handle };
}
