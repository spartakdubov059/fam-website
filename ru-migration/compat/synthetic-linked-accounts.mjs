// Integration fixture only: signed synthetic legacy proof and trusted synthetic
// target sessions. No real OAuth, credentials, or live database connections.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createLegacySupabaseLinkProofVerifier } from '../app/backend/auth/legacy-supabase-link-proof.mjs';
import { createYandexLinkProofVerifier } from '../app/backend/auth/yandex-link-proof.mjs';
import { createLegacyAccountLinkService } from '../app/backend/services/legacy-account-link.mjs';
import { createLegacyLinkChallengeIssuer } from '../app/backend/services/legacy-link-challenge.mjs';
import { createYdbLegacyAccountLinkRepository } from './legacy-account-link-ydb.mjs';
import { createLegacyProfileStageRepository, stageLegacyProfileExport } from './synthetic-profile-stage-ydb.mjs';
import { createPostgresLegacyAuthStatusReader } from './legacy-auth-status-reader.mjs';

export async function rehearseSyntheticLinkedAccounts({ sql, pool, exported, school, users, subjects }) {
  const staged = await stageLegacyProfileExport({ exported, schoolIds: [school],
    repository: createLegacyProfileStageRepository(sql, { schoolIds: [school] }) });
  if (!staged.ok || staged.inserted !== users.length) throw Error('synthetic profile staging failed');
  const repository = createYdbLegacyAccountLinkRepository(sql);
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'ES256', use: 'sig' };
  const issuer = 'https://synthetic.example.test/auth/v1';
  const readAuthStatus = createPostgresLegacyAuthStatusReader({ pool });
  const verifyLegacyProof = createLegacySupabaseLinkProofVerifier({ issuer,
    resolveTrustedKey: async kid => kid === key.kid ? key : null,
    readChallenge: repository.readProofChallenge, readAuthStatus });
  // Only this fixture creates these trusted target identities.
  const authenticateTarget = async request => request?.synthetic === true ? request.identity : null;
  const challengeIssuer = createLegacyLinkChallengeIssuer({ authenticateTarget, repository });
  const service = createLegacyAccountLinkService({ repository, verifyLegacyProof,
    verifyYandexProof: createYandexLinkProofVerifier({ authenticate: authenticateTarget }) });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  for (const user of users) {
    const subject = subjects?.[user] ?? String(randomBytes(6).readUIntBE(0, 6));
    if (!/^\d{1,40}$/.test(subject)) throw Error('invalid synthetic subject');
    const now = Math.floor(Date.now() / 1000);
    const request = { synthetic: true, identity: { issuer: 'https://login.yandex.ru', subject,
      authenticated_at: now } };
    const challenge = await challengeIssuer.issue({ legacyUserId: user }, request);
    if (!challenge.ok) throw Error('synthetic challenge failed');
    request.identity.link_challenge = challenge.challengeId;
    const receipt = await repository.readProofChallenge(challenge.challengeId);
    for (let i = 0; receipt && Math.floor(Date.now() / 1000) < receipt.issuedAtSeconds && i < 150; i++) await delay(100);
    if (!receipt || Math.floor(Date.now() / 1000) < receipt.issuedAtSeconds) throw Error('synthetic clock mismatch');
    const seconds = Math.floor(Date.now() / 1000);
    const payload = `${encode({ alg: 'ES256', kid: key.kid, typ: 'JWT' })}.${encode({
      iss: issuer, aud: 'authenticated', role: 'authenticated', is_anonymous: false, sub: user,
      session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', iat: seconds, exp: seconds + 600,
      amr: [{ method: 'password', timestamp: seconds }] })}`;
    const token = `${payload}.${sign('sha256', Buffer.from(payload), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const input = { challengeId: challenge.challengeId, legacyProof: token };
    if (!(await service.link(input, request)).ok || (await service.link(input, request)).ok)
      throw Error('synthetic signed account link or replay check failed');
    const linked = (await sql`SELECT user_id,school_id,role FROM fam_user_profiles
      WHERE issuer='https://login.yandex.ru' AND subject=${subject};`)[0];
    if (linked.length !== 1 || linked[0].user_id !== user || linked[0].school_id !== school || linked[0].role !== 'student')
      throw Error('synthetic linked identity mismatch');
  }
}
