import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createLegacySupabaseLinkProofVerifier } from '../auth/legacy-supabase-link-proof.mjs';

const issuer = 'https://synthetic.example.test/auth/v1';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const challengeId = 'a'.repeat(64), seconds = 1800000000;
function fixture(algorithm = 'ES256') {
  const pair = algorithm === 'ES256' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: algorithm, use: 'sig' };
  const claims = { iss: issuer, aud: 'authenticated', role: 'authenticated', is_anonymous: false, sub: user,
    session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', iat: seconds - 10, exp: seconds + 600,
    amr: [{ method: 'password', timestamp: seconds - 30 }] };
  const challenge = { challengeId, userId: user, profileVersion: 'b'.repeat(64), issuedAtSeconds: seconds - 60,
    expiresAtSeconds: seconds + 60, consumed: false };
  const status = { deletedAt: null, bannedUntil: null, isAnonymous: false, checkedAt: seconds - 1 };
  const options = { issuer, now: () => seconds * 1000, resolveTrustedKey: async kid => kid === jwk.kid ? jwk : null,
    readChallenge: async () => challenge, readAuthStatus: async () => status };
  const token = () => {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${encode({ alg: algorithm, kid: jwk.kid, typ: 'JWT' })}.${encode(claims)}`;
    const signature = sign('sha256', Buffer.from(input), algorithm === 'ES256'
      ? { key: pair.privateKey, dsaEncoding: 'ieee-p1363' } : pair.privateKey);
    return `${input}.${signature.toString('base64url')}`;
  };
  return { claims, challenge, status, options, token };
}
for (const algorithm of ['ES256', 'RS256']) test(`verifies a fresh ${algorithm} source login bound to the challenge`, async () => {
  const f = fixture(algorithm);
  assert.deepEqual(await createLegacySupabaseLinkProofVerifier(f.options)(f.token(), challengeId), {
    challengeId, userId: user, profileVersion: f.challenge.profileVersion, verifiedAt: seconds - 30, authUser: f.status,
  });
});
const cases = [
  ['wrong issuer', f => { f.claims.iss = 'https://other.example.test/auth/v1'; }],
  ['expired token', f => { f.claims.exp = seconds; }],
  ['anonymous identity', f => { f.claims.is_anonymous = true; }],
  ['refresh only', f => { f.claims.amr = [{ method: 'token_refresh', timestamp: seconds - 1 }]; }],
  ['login before challenge', f => { f.claims.amr[0].timestamp = seconds - 61; }],
  ['future login', f => { f.claims.amr[0].timestamp = seconds + 1; }],
  ['wrong user', f => { f.challenge.userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'; }],
  ['consumed challenge', f => { f.challenge.consumed = true; }],
  ['expired challenge', f => { f.challenge.expiresAtSeconds = seconds; }],
  ['deleted user', f => { f.status.deletedAt = '2026-01-01T00:00:00Z'; }],
  ['banned user', f => { f.status.bannedUntil = '2099-01-01T00:00:00Z'; }],
  ['stale status', f => { f.status.checkedAt = seconds - 301; }],
  ['untrusted key', f => { f.options.resolveTrustedKey = async () => null; }],
];
for (const [name, change] of cases) test(`rejects ${name}`, async () => {
  const f = fixture(); change(f);
  assert.equal(await createLegacySupabaseLinkProofVerifier(f.options)(f.token(), challengeId), null);
});
test('rejects altered signature and mismatched challenge', async () => {
  const f = fixture(), verify = createLegacySupabaseLinkProofVerifier(f.options), token = f.token();
  const parts = token.split('.'); const sig = Buffer.from(parts[2], 'base64url'); sig[0] ^= 1;
  assert.equal(await verify(`${parts[0]}.${parts[1]}.${sig.toString('base64url')}`, challengeId), null);
  assert.equal(await verify(token, 'c'.repeat(64)), null);
});

test('proof uses a final clock after asynchronous status reads', async () => {
  const f = fixture();
  let current = seconds * 1000;
  f.options.now = () => current;
  f.options.readAuthStatus = async () => {
    current += 1000;
    return { ...f.status, checkedAt: Math.floor(current / 1000) };
  };
  assert.ok(await createLegacySupabaseLinkProofVerifier(f.options)(f.token(), challengeId));
  f.options.readAuthStatus = async () => {
    current += 600000;
    return { ...f.status, checkedAt: Math.floor(current / 1000) };
  };
  assert.equal(await createLegacySupabaseLinkProofVerifier(f.options)(f.token(), challengeId), null);
});
