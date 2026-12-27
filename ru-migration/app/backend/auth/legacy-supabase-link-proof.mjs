import { createPublicKey, verify } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const methods = new Set(['password', 'oauth', 'otp', 'magiclink', 'sso/saml']);
const exact = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
function decode(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('invalid JWT encoding');
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw new Error('noncanonical JWT encoding');
  return bytes;
}

// Offline verifier. The key resolver must use the operator-pinned project JWKS,
// never a URL or key supplied by the token. Readers must be trusted server adapters.
// This module is deliberately not wired to HTTP or a production source.
export function createLegacySupabaseLinkProofVerifier({ issuer, resolveTrustedKey, readChallenge, readAuthStatus, now = Date.now } = {}) {
  let url;
  try { url = new URL(issuer); } catch { throw new TypeError('invalid legacy issuer'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
      || url.pathname !== '/auth/v1' || url.href !== issuer
      || ![resolveTrustedKey, readChallenge, readAuthStatus, now].every(fn => typeof fn === 'function')) {
    throw new TypeError('trusted legacy proof adapters are required');
  }
  return async function verifyLegacyProof(token, challengeId) {
    try {
      if (typeof token !== 'string' || token.length < 20 || token.length > 8192
          || typeof challengeId !== 'string' || !HEX.test(challengeId)) return null;
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const header = JSON.parse(decode(parts[0]).toString('utf8'));
      const claims = JSON.parse(decode(parts[1]).toString('utf8'));
      if (!header || !['RS256', 'ES256'].includes(header.alg) || typeof header.kid !== 'string'
          || !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid)
          || Object.keys(header).some(key => !['alg', 'kid', 'typ'].includes(key))
          || (header.typ !== undefined && header.typ !== 'JWT')) return null;
      const jwk = await resolveTrustedKey(header.kid, header.alg);
      if (!jwk || jwk.kid !== header.kid || (jwk.alg && jwk.alg !== header.alg)
          || (jwk.use && jwk.use !== 'sig') || (jwk.key_ops && (!Array.isArray(jwk.key_ops) || !jwk.key_ops.includes('verify')))
          || Object.hasOwn(jwk, 'd')
          || (header.alg === 'RS256' ? jwk.kty !== 'RSA' : jwk.kty !== 'EC' || jwk.crv !== 'P-256')) return null;
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      if (header.alg === 'RS256' && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return null;
      const signature = decode(parts[2]);
      if (header.alg === 'ES256' && signature.length !== 64) return null;
      if (!verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`),
        header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, signature)) return null;
      let milliseconds = now();
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) return null;
      let seconds = Math.floor(milliseconds / 1000);
      if (!claims || claims.iss !== issuer || claims.aud !== 'authenticated' || claims.role !== 'authenticated'
          || claims.is_anonymous !== false || typeof claims.sub !== 'string' || !UUID.test(claims.sub)
          || typeof claims.session_id !== 'string' || !UUID.test(claims.session_id)
          || !Number.isSafeInteger(claims.exp) || claims.exp <= seconds
          || !Number.isSafeInteger(claims.iat) || claims.iat > seconds || claims.iat < 0 || claims.exp <= claims.iat
          || (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > seconds))
          || !Array.isArray(claims.amr) || claims.amr.length > 32) return null;
      // Token refresh is not a fresh authentication event.
      const authTimes = claims.amr.filter(item => exact(item, ['method', 'timestamp']) && methods.has(item.method)
        && Number.isSafeInteger(item.timestamp) && item.timestamp >= 0 && item.timestamp <= claims.iat && item.timestamp <= seconds
        && seconds - item.timestamp <= 300).map(item => item.timestamp);
      if (!authTimes.length) return null;
      const challenge = await readChallenge(challengeId);
      if (!exact(challenge, ['challengeId', 'userId', 'profileVersion', 'issuedAtSeconds', 'expiresAtSeconds', 'consumed'])
          || challenge.challengeId !== challengeId || challenge.userId !== claims.sub
          || typeof challenge.profileVersion !== 'string' || !HEX.test(challenge.profileVersion)
          || challenge.consumed !== false || !Number.isSafeInteger(challenge.issuedAtSeconds) || challenge.issuedAtSeconds < 0
          || challenge.issuedAtSeconds > seconds || !authTimes.some(time => time >= challenge.issuedAtSeconds)
          || !Number.isSafeInteger(challenge.expiresAtSeconds)
          || challenge.expiresAtSeconds <= seconds) return null;
      const authUser = await readAuthStatus(claims.sub);
      // Trusted reads may cross a second boundary. Recheck all time-sensitive
      // claims against the same final clock before accepting the proof.
      milliseconds = now();
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) return null;
      seconds = Math.floor(milliseconds / 1000);
      if (claims.exp <= seconds || claims.iat > seconds || (claims.nbf !== undefined && claims.nbf > seconds)
          || challenge.issuedAtSeconds > seconds || challenge.expiresAtSeconds <= seconds
          || !authTimes.some(time => time >= challenge.issuedAtSeconds && seconds - time <= 300)) return null;
      if (!exact(authUser, ['deletedAt', 'bannedUntil', 'isAnonymous', 'checkedAt'])
          || authUser.deletedAt !== null || authUser.isAnonymous !== false
          || !Number.isSafeInteger(authUser.checkedAt) || authUser.checkedAt < 0
          || authUser.checkedAt > seconds || seconds - authUser.checkedAt > 300) return null;
      if (authUser.bannedUntil !== null) {
        if (typeof authUser.bannedUntil !== 'string' || !Number.isFinite(Date.parse(authUser.bannedUntil))
            || Date.parse(authUser.bannedUntil) > milliseconds) return null;
      }
      return Object.freeze({ challengeId, userId: claims.sub, profileVersion: challenge.profileVersion,
        verifiedAt: Math.max(...authTimes.filter(time => time >= challenge.issuedAtSeconds && seconds - time <= 300)), authUser: Object.freeze({ ...authUser }) });
    } catch { return null; }
  };
}
