import pg from 'pg';
import { createPostgresLegacyAuthStatusReader } from '../auth/legacy-auth-status-reader.mjs';
import { createLegacySupabaseJwksResolver } from '../auth/legacy-supabase-jwks.mjs';
import { createLegacySupabaseLinkProofVerifier } from '../auth/legacy-supabase-link-proof.mjs';
import { createYandexLinkProofVerifier } from '../auth/yandex-link-proof.mjs';
import { createYdbLegacyAccountLinkRepository } from '../repositories/legacy-account-link-ydb.mjs';
import { createLegacyAuthorityReceiptVerifier } from './legacy-authority-receipt.mjs';
import { createLegacyAccountLinkService } from './legacy-account-link.mjs';
import { createLegacyLinkChallengeIssuer } from './legacy-link-challenge.mjs';
import { createLegacyLinkHttp } from './legacy-link-http.mjs';

// Disabled by default. Configuration is intended only for an explicitly
// authorized migration environment. No connection is opened at construction.
export function createLegacyLinkRuntime({ env = {}, sql, authenticate, stepUpCookie, fetchImpl = globalThis.fetch,
  Pool = pg.Pool, now = Date.now } = {}) {
  if (env.FAM_RU_LEGACY_LINK_ENABLED !== '1') return null;
  let issuer, database, callback;
  try {
    issuer = new URL(env.FAM_RU_LEGACY_LINK_ISSUER);
    database = new URL(env.FAM_RU_LEGACY_LINK_DATABASE_URL);
    callback = new URL(env.FAM_RU_YANDEX_REDIRECT_URI);
  } catch { throw new TypeError('complete authorized legacy link configuration required'); }
  if (issuer.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/.test(issuer.hostname)
      || issuer.pathname !== '/auth/v1' || issuer.search || issuer.hash || issuer.username || issuer.password || issuer.port
      || !['postgres:', 'postgresql:'].includes(database.protocol) || !database.hostname || !database.username
      || !database.password || !database.pathname.slice(1) || database.search || database.hash
      || callback.protocol !== 'https:' || callback.pathname !== '/auth/yandex/callback'
      || typeof authenticate !== 'function' || typeof stepUpCookie?.read !== 'function'
      || typeof sql?.begin !== 'function' || typeof Pool !== 'function' || typeof now !== 'function') {
    throw new TypeError('complete authorized legacy link configuration required');
  }
  let verifyAuthorityReceipt;
  if (env.FAM_RU_LEGACY_AUTHORITY_REVIEWERS) {
    // Server-only public keys and scopes, provisioned independently.
    let reviewers;
    try { reviewers = JSON.parse(env.FAM_RU_LEGACY_AUTHORITY_REVIEWERS); }
    catch { throw new TypeError('invalid authority reviewer configuration'); }
    verifyAuthorityReceipt = createLegacyAuthorityReceiptVerifier({ reviewers, now });
  }
  const repository = createYdbLegacyAccountLinkRepository(sql, { verifyAuthorityReceipt });
  const pool = new Pool({ host: database.hostname, port: Number(database.port || 5432),
    user: decodeURIComponent(database.username), password: decodeURIComponent(database.password),
    database: decodeURIComponent(database.pathname.slice(1)), ssl: { rejectUnauthorized: true },
    max: 2, connectionTimeoutMillis: 3000, idleTimeoutMillis: 10000 });
  // Idle connection errors must never crash the process or disclose credentials.
  pool.on?.('error', () => {});
  const confirmed = async req => {
    const identity = await authenticate(req);
    if (!identity) return null;
    const at = stepUpCookie.read(req, identity);
    return at ? { ...identity, step_up_confirmed_at: at } : identity;
  };
  const issuerUrl = issuer.href;
  const verifyLegacyProof = createLegacySupabaseLinkProofVerifier({ issuer: issuerUrl,
    resolveTrustedKey: createLegacySupabaseJwksResolver({ issuer: issuerUrl, fetchImpl, now }),
    readChallenge: repository.readProofChallenge, readAuthStatus: createPostgresLegacyAuthStatusReader({ pool, now }), now });
  const linker = createLegacyAccountLinkService({ repository, verifyLegacyProof, now,
    verifyYandexProof: createYandexLinkProofVerifier({ authenticate: confirmed, now }) });
  const handle = createLegacyLinkHttp({ origin: callback.origin, linker,
    issuer: createLegacyLinkChallengeIssuer({ authenticateTarget: confirmed, repository, now }) });
  const publicKey=env.FAM_RU_LEGACY_LINK_PUBLIC_KEY;
  let publicConfig=null;
  if(publicKey){
    let legacyAnon=false;
    try { const parts=publicKey.split('.');const claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
      legacyAnon=parts.length===3&&claims.role==='anon'&&claims.ref===issuer.hostname.split('.')[0]; } catch {}
    if(!/^sb_publishable_[A-Za-z0-9_-]{20,200}$/.test(publicKey)&&!legacyAnon){
      void pool.end();throw new TypeError('public source key required');
    }
    publicConfig=Object.freeze({issuer:issuerUrl,publicKey});
  }
  return Object.freeze({ handle, publicConfig, close: () => pool.end() });
}
