// Used only by the explicitly enabled, access-gated staging entry point.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const STAGE_ISSUER = 'https://synthetic.invalid/volna-stage';
export const STAGE_LABELS = Object.freeze(['student','second','admin','council']);
const cookieName = '__Host-volna_stage';
const lifetime = 15 * 60;
export function createStageSyntheticAuth({ marker, secret, now = Date.now }) {
  if (!/^[a-f0-9]{32}$/.test(marker || '') || !/^[A-Za-z0-9_-]{43,128}$/.test(secret || '')
      || typeof now !== 'function') throw new Error('INVALID_STAGE_SYNTHETIC_AUTH');
  const sign = body => createHmac('sha256', secret).update('volna-stage-session-v1\\0').update(body).digest();
  const cookie = (value, age) => cookieName + '=' + value + '; Path=/; Max-Age=' + age + '; Secure; HttpOnly; SameSite=Lax';
  function issue(label) {
    if (!STAGE_LABELS.includes(label)) throw new Error('INVALID_STAGE_ROLE');
    const body = Buffer.from(JSON.stringify({ marker, label, exp: Math.floor(now()/1000)+lifetime,
      nonce: randomBytes(16).toString('hex') })).toString('base64url');
    return cookie(body + '.' + sign(body).toString('base64url'), lifetime);
  }
  function authenticate(req) {
    const matches = String(req.headers?.cookie || '').split(';').map(x=>x.trim()).filter(x=>x.startsWith(cookieName+'='));
    if (matches.length !== 1) return null;
    const value = matches[0].slice(cookieName.length+1);
    if (value.length > 512 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) return null;
    const [body, signature] = value.split('.');
    const expected = sign(body), received = Buffer.from(signature,'base64url');
    if (received.length !== expected.length || !timingSafeEqual(received,expected)) return null;
    try {
      const data = JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
      const time = Math.floor(now()/1000);
      if (data.marker !== marker || !STAGE_LABELS.includes(data.label) || !/^[a-f0-9]{32}$/.test(data.nonce || '')
          || !Number.isSafeInteger(data.exp) || data.exp <= time || data.exp > time+lifetime) return null;
      const sessionBinding = createHash('sha256').update('volna-stage-binding\\0').update(data.nonce).digest('hex');
      return { issuer: STAGE_ISSUER, subject: marker + ':' + data.label, session_binding: sessionBinding,
        authenticated_at: null };
    } catch { return null; }
  }
  return Object.freeze({ issue, authenticate, clear: () => cookie('',0) });
}
