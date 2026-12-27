// Integration fixture only: signed synthetic legacy proof and trusted synthetic
// target sessions. No real OAuth, credentials, or live database connections.
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createLegacySupabaseLinkProofVerifier } from '../app/backend/auth/legacy-supabase-link-proof.mjs';
import { createYandexLinkProofVerifier } from '../app/backend/auth/yandex-link-proof.mjs';
import { createLegacyAuthorityReceiptVerifier } from '../app/backend/services/legacy-authority-receipt.mjs';
import { createLegacyAccountLinkService } from '../app/backend/services/legacy-account-link.mjs';
import { createLegacyLinkChallengeIssuer } from '../app/backend/services/legacy-link-challenge.mjs';
import { createYdbLegacyAccountLinkRepository } from './legacy-account-link-ydb.mjs';
import { createLegacyProfileStageRepository, stageLegacyProfileExport } from './synthetic-profile-stage-ydb.mjs';
import { createPostgresLegacyAuthStatusReader } from './legacy-auth-status-reader.mjs';

export async function rehearseSyntheticLinkedAccounts({ sql, pool, exported, school, users, subjects, approvedRoles = {} }) {
  const staged = await stageLegacyProfileExport({ exported, schoolIds: [school],
    repository: createLegacyProfileStageRepository(sql, { schoolIds: [school] }) });
  if (!staged.ok || staged.inserted + staged.unchanged !== users.length) throw Error('synthetic profile staging failed');
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'synthetic', alg: 'ES256', use: 'sig' };
  const issuer = 'https://synthetic.example.test/auth/v1';
  // The disposable YDB VM can lag the host after sleep. All synthetic proofs
  // use the database clock plus monotonic elapsed time. Production verifiers
  // retain their independent real-time clock and strict expiry checks.
  const clockRow = (await sql`SELECT CurrentUtcTimestamp() AS now;`)[0][0];
  const clockBase = new Date(clockRow.now).getTime(), monotonicBase = performance.now();
  if (!Number.isSafeInteger(clockBase)) throw Error('synthetic database clock unavailable');
  const syntheticNow = () => Math.floor(clockBase + performance.now() - monotonicBase);
  // This signer exists only in the disposable test fixture. Approval must be
  // explicitly supplied by the test owner, never inferred from source roles.
  const authorityPair = generateKeyPairSync('ed25519');
  const verifyAuthorityReceipt = createLegacyAuthorityReceiptVerifier({ now: syntheticNow, reviewers: [{
    id: 'synthetic-independent-reviewer', publicKey: authorityPair.publicKey.export({ type: 'spki', format: 'pem' }),
    schools: [school], roles: ['school_admin', 'council_member'],
  }] });
  const repository = createYdbLegacyAccountLinkRepository(sql, { verifyAuthorityReceipt });
  const readAuthStatus = createPostgresLegacyAuthStatusReader({ pool, now: syntheticNow });
  const verifyLegacyProof = createLegacySupabaseLinkProofVerifier({ issuer, now: syntheticNow,
    resolveTrustedKey: async kid => kid === key.kid ? key : null,
    readChallenge: repository.readProofChallenge, readAuthStatus });
  // Only this fixture creates these trusted target identities.
  const authenticateTarget = async request => request?.synthetic === true ? request.identity : null;
  const challengeIssuer = createLegacyLinkChallengeIssuer({ authenticateTarget, repository, now: syntheticNow });
  let proofState = {};
  const verifyTarget = createYandexLinkProofVerifier({ authenticate: authenticateTarget, now: syntheticNow });
  const service = createLegacyAccountLinkService({ now: syntheticNow,
    repository: { async linkVerifiedAccount(input) {
      const result = await repository.linkVerifiedAccount(input);
      proofState.repository = result?.code ?? 'failed';
      return result;
    } },
    async verifyLegacyProof(...args) { const result = await verifyLegacyProof(...args); proofState.source = Boolean(result); return result; },
    async verifyYandexProof(...args) { const result = await verifyTarget(...args); proofState.target = Boolean(result); return result; },
  });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  for (const user of users) {
    // Stable synthetic identifiers allow a restore to prove identity continuity.
    const syntheticNumber = BigInt('0x' + createHash('sha256').update('synthetic:' + user).digest('hex').slice(0, 16)) % (10n ** 19n);
    const subject = subjects?.[user] ?? '9' + String(syntheticNumber).padStart(19, '0');
    if (!/^\d{1,40}$/.test(subject)) throw Error('invalid synthetic subject');
    const now = Math.floor(syntheticNow() / 1000);
    const approval = Object.hasOwn(approvedRoles, user) ? approvedRoles[user] : null;
    if (approval !== null) {
      if (!['school_admin','council_member'].includes(approval)) throw Error('invalid synthetic approval');
      const stagedRows = (await sql`SELECT profile_version,school_id,role,person_type,link_eligible
        FROM fam_legacy_migration_profiles WHERE user_id=${user} LIMIT 2;`)[0];
      if (stagedRows.length !== 1 || stagedRows[0].school_id !== school || stagedRows[0].role !== approval
          || stagedRows[0].link_eligible !== true) throw Error('synthetic approval scope mismatch');
      const staged = stagedRows[0];
      const receiptId = createHash('sha256').update('synthetic-receipt:' + user + ':' + subject).digest('hex');
      const payload = JSON.stringify(['v1','synthetic-independent-reviewer',user,staged.profile_version,
        school,approval,staged.person_type,'https://login.yandex.ru',subject,now-1,now+600,receiptId]);
      const signature = sign(null, Buffer.from(payload), authorityPair.privateKey).toString('base64url');
      await sql`INSERT INTO fam_legacy_migration_authority_receipts
        (user_id,profile_version,issuer,subject,payload,signature,consumed)
        VALUES (${user},${staged.profile_version},'https://login.yandex.ru',${subject},${payload},${signature},false);`;
    }
    const request = { synthetic: true, identity: { issuer: 'https://login.yandex.ru', subject,
      authenticated_at: now, step_up_confirmed_at: now } };
    const challenge = await challengeIssuer.issue({ legacyUserId: user }, request);
    if (!challenge.ok) throw Error('synthetic challenge failed');
    request.identity.link_challenge = challenge.challengeId;
    const receipt = await repository.readProofChallenge(challenge.challengeId);
    for (let i = 0; receipt && Math.floor(syntheticNow() / 1000) < receipt.issuedAtSeconds && i < 150; i++) await delay(100);
    if (!receipt || Math.floor(syntheticNow() / 1000) < receipt.issuedAtSeconds) throw Error('synthetic clock mismatch');
    const seconds = Math.floor(syntheticNow() / 1000);
    const payload = `${encode({ alg: 'ES256', kid: key.kid, typ: 'JWT' })}.${encode({
      iss: issuer, aud: 'authenticated', role: 'authenticated', is_anonymous: false, sub: user,
      session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', iat: seconds, exp: seconds + 600,
      amr: [{ method: 'password', timestamp: seconds }] })}`;
    const token = `${payload}.${sign('sha256', Buffer.from(payload), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const input = { challengeId: challenge.challengeId, legacyProof: token };
    const linkedResult = await service.link(input, request);
    const replayResult = linkedResult.ok ? await service.link(input, request) : null;
    if (!linkedResult.ok || replayResult?.ok)
      throw Error('synthetic signed account link or replay check failed: ' + JSON.stringify(proofState) + '/' + (replayResult?.code ?? 'not_run'));
    const linked = (await sql`SELECT user_id,school_id,role FROM fam_user_profiles
      WHERE issuer='https://login.yandex.ru' AND subject=${subject};`)[0];
    if (linked.length !== 1 || linked[0].user_id !== user || linked[0].school_id !== school || linked[0].role !== (approval ?? 'student'))
      throw Error('synthetic linked identity mismatch');
  }
}

// The recovery adapter accepts only an independently supplied synthetic
// subject map and explicit privileged-role approvals. Backup claims alone
// cannot create a subject mapping or approve a role.
export function createSyntheticRecoveryLinker({sql,pool,exported,school,subjects,approvedRoles={}}={}) {
  if(typeof sql!=='function'||!pool||!exported||typeof school!=='string'||!school.startsWith('synthetic-')
    ||!subjects||typeof subjects!=='object'||!approvedRoles||typeof approvedRoles!=='object')
    throw Error('invalid synthetic recovery configuration');
  return async function linkVerifiedSyntheticIdentities(missing) {
    if(!Array.isArray(missing)||!missing.length||missing.length>10000)throw Error('invalid synthetic recovery scope');
    const users=new Set(), targets=new Set();
    for(const row of missing) {
      const expectedSubject=Object.hasOwn(subjects,row?.user_id??'')?subjects[row.user_id]:null;
      const approvedRole=Object.hasOwn(approvedRoles,row?.user_id??'')?approvedRoles[row.user_id]:'student';
      if(!row||row.school_id!==school||row.issuer!=='https://login.yandex.ru'||row.active!==true
        ||typeof row.user_id!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.user_id))
        ||typeof expectedSubject!=='string'||!/^9[0-9]{19}$/.test(expectedSubject)||row.subject!==expectedSubject
        ||!['student','council_member','school_admin'].includes(approvedRole)||row.role!==approvedRole
        ||users.has(row.user_id)||targets.has(expectedSubject))throw Error('synthetic recovery authority mismatch');
      users.add(row.user_id);targets.add(expectedSubject);
    }
    await rehearseSyntheticLinkedAccounts({sql,pool,exported,school,users:[...users],subjects,approvedRoles});
  };
}
