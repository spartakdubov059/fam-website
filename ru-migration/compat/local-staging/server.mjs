// Local synthetic rehearsal only. Never imported by the deployed application.
import { createServer } from 'node:http';
import { randomBytes, randomUUID, generateKeyPairSync, sign, timingSafeEqual, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createRequestHandler } from '../../app/backend/server.mjs';
import { createDatabaseActorResolver } from '../../app/backend/auth/database-actor.mjs';
import { createSuspensionWriteGuard } from '../../app/backend/auth/suspension-write-guard.mjs';
import { createYdbListingsRepository } from '../../app/backend/repositories/ydb-listings.mjs';
import { createListingsApi } from '../../app/backend/services/listings-api.mjs';
import { createMediaApi } from '../../app/backend/services/media-api.mjs';
import { createS3PendingImageStore } from '../../app/backend/media/s3-pending-store.mjs';
import { createStepUpCookie } from '../../app/backend/auth/step-up-cookie.mjs';
import { createYandexLinkProofVerifier } from '../../app/backend/auth/yandex-link-proof.mjs';
import { createLegacySupabaseLinkProofVerifier } from '../../app/backend/auth/legacy-supabase-link-proof.mjs';
import { createLegacyLinkChallengeIssuer } from '../../app/backend/services/legacy-link-challenge.mjs';
import { createLegacyAccountLinkService } from '../../app/backend/services/legacy-account-link.mjs';
import { createLegacyLinkHttp } from '../../app/backend/services/legacy-link-http.mjs';
import { createYdbLegacyAccountLinkRepository } from '../legacy-account-link-ydb.mjs';
import { mapLegacyProfileForMigration, legacyProfileStageDigest } from '../../app/backend/services/legacy-profile-migration.mjs';
import { httpPort as port, ydbPort } from './staging-config.mjs';
import { createYandexIdAuth } from '../../app/backend/auth/yandex-id.mjs';
import { createYdbSessionStore } from '../../app/backend/auth/ydb-session-store.mjs';
import { createSyntheticYandexProvider } from './synthetic-yandex-provider.mjs';
import { createLocalStaffDemo } from './staff-demo.mjs';
import { createLocalStaffScheduler } from './staff-scheduler.mjs';
import { createLocalDatabaseReadiness } from './database-readiness.mjs';

const host = process.env.FAM_RU_REUSE_SYNTHETIC_RUN_ID ? 'localhost' : '127.0.0.1';
const origin = `http://${host}:${port}`;
let previewRevision = 'unversioned';
try {
  const value = (await readFile(new URL('../../../.local-preview-revision', import.meta.url), 'utf8')).trim();
  if (!/^[a-f0-9]{40}$/.test(value)) throw new Error('Invalid local preview revision');
  previewRevision = value;
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const issuer = 'https://local-staging.invalid';
const school = 'synthetic-staging-school';
const legacyId = 'edededed-eded-4ded-8ded-edededed4444';
const linkSubject = '987654321';
const accounts = Object.freeze({
  student: { id: '11111111-1111-4111-8111-111111111111', role: 'student', first: 'Тест', last: 'Ученик' },
  second: { id: '22222222-2222-4222-8222-222222222222', role: 'student', first: 'Второй', last: 'Ученик' },
  admin: { id: '33333333-3333-4333-8333-333333333333', role: 'school_admin', first: 'Тест', last: 'Администратор' },
  council: { id: '44444444-4444-4444-8444-444444444444', role: 'council_member', first: 'Тест', last: 'Совет' },
});
// The runner creates a new disposable database and explicitly passes this marker.
if (process.env.FAM_RU_LOCAL_SYNTHETIC !== '1') throw new Error('Use run.sh to start the disposable synthetic staging database');
const runId = process.env.FAM_RU_STAGING_RUN_ID;
if (!runId || !/^[a-f0-9]{32}$/.test(runId)) throw new Error('Unique staging run ID required');
// A local YDB advertises its container port. Keep every RPC on the selected
// loopback port instead of following discovery to another running database.
const driver = new Driver(`grpc://127.0.0.1:${ydbPort}/local`, { 'ydb.sdk.enable_discovery': false });
await driver.ready();
const sql = query(driver);
// The disposable YDB VM can lag the host after sleep. Use one clock for
// synthetic link proofs and their database-issued challenges.
const clockRows = await sql`SELECT CurrentUtcTimestamp() AS server_time;`;
const databaseTime = new Date(clockRows[0]?.[0]?.server_time).getTime();
if (!Number.isFinite(databaseTime)) throw new Error('Cannot read synthetic database clock');
const clockOffset = databaseTime - Date.now();
const syntheticNow = () => Date.now() + clockOffset;
const sharedSourceRunId = process.env.FAM_RU_REUSE_SYNTHETIC_RUN_ID;
try {
  if (sharedSourceRunId) {
    const { verifySharedSyntheticSource } = await import('./shared-synthetic-source.mjs');
    await verifySharedSyntheticSource({ runId: sharedSourceRunId, httpPort: port, ydbPort });
  } else {
  const profiles = await sql`SELECT user_id FROM fam_user_profiles LIMIT 1;`;
  if (profiles[0]?.length) throw new Error('Refusing to seed a nonempty profile database');
  await sql`INSERT INTO fam_schools (id, name, city) VALUES (${school}, 'Тестовая школа', 'Казань');`;
  await sql`INSERT INTO fam_school_bootstrap_seals (school_id, sealed_at) VALUES (${school}, CurrentUtcTimestamp());`;
  for (const [subject, account] of Object.entries(accounts)) {
    await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name, city)
      VALUES (${issuer}, ${subject}, ${account.id}, ${school}, ${account.role}, true, ${account.first}, ${account.last}, '8А', 'Казань');`;
  }
  const prepared = mapLegacyProfileForMigration({ id: legacyId, school_id: school, role: 'student', active: true,
    first_name: 'Synthetic', last_name: 'Migration', class_name: '8А', city: null, avatar_url: null,
    person_type: 'student', staff_position: null, staff_verification_status: 'not_required' }, { schoolIds: [school] });
  if (!prepared.ok) throw new Error('Synthetic legacy profile preparation failed');
  await sql`INSERT INTO fam_legacy_migration_profiles (user_id, profile_version, ready, link_eligible, school_id, role, active,
    first_name, last_name, class_name, person_type, staff_verification_status)
    VALUES (${legacyId}, ${legacyProfileStageDigest(prepared.profile, { linkEligible: true })}, true, true, ${school}, 'student', true,
      'Synthetic', 'Migration', '8А', 'student', 'not_required');`;
  }
} catch (error) { await driver.close(); throw error; }
const sessions = new Map();
// Additional identities exist only for this disposable loopback process.
const demoIdentities = new Map();
const mailbox = new Map();
// Optional real S3 rehearsal is confined to the fixed loopback MinIO endpoint.
const syntheticS3 = process.env.FAM_RU_SYNTHETIC_S3_ENDPOINT;
if (syntheticS3 && syntheticS3 !== 'http://127.0.0.1:19000') throw new Error('Only the disposable loopback S3 endpoint is allowed');
const objects = new Map();
const mediaConfig = { FAM_RU_S3_ENDPOINT: 'http://127.0.0.1:19000', FAM_RU_S3_BUCKET: 'synthetic-local',
  FAM_RU_S3_ACCESS_KEY_ID: 'synthetic-test-user', FAM_RU_S3_SECRET_ACCESS_KEY: 'synthetic-test-password', FAM_RU_S3_REGION: 'us-east-1' };
const memoryMedia = {
  send: async input => {
    if (input.IfNoneMatch === '*' && objects.has(input.Key)) throw Object.assign(new Error('exists'), { name: 'PreconditionFailed' });
    if (objects.size >= 100 && !objects.has(input.Key)) throw new Error('local media capacity reached');
    objects.set(input.Key, { bytes: Buffer.from(input.Body), type: input.ContentType });
  },
  get: async input => { const object = objects.get(input.Key); if (!object) throw new Error('object not found');
    return { ContentType: object.type, ContentLength: object.bytes.length, Body: Readable.from([object.bytes]) }; },
  remove: async input => { objects.delete(input.Key); },
  list: async input => ({ IsTruncated: false, Contents: [...objects.keys()].filter(key => key.startsWith(input.Prefix)).map(Key => ({ Key })) }),
};
const media = createS3PendingImageStore(mediaConfig, syntheticS3 ? undefined : memoryMedia);
if (syntheticS3 && !await media.checkAvailability()) throw new Error('Disposable synthetic S3 bucket unavailable');
function authenticate(req) {
  const token = /(?:^|;\s*)fam_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  const session = sessions.get(token);
  if (!session || session.expires < Date.now()) { if (token) sessions.delete(token); return null; }
  const sessionBinding = createHash('sha256').update('local-step-up-session\0').update(token).digest('hex');
  if (session.subject === 'link') return { issuer: 'https://login.yandex.ru', subject: linkSubject,
    session_binding: sessionBinding, email: 'link@example.test', authenticated_at: null, ...(session.challenge ? { link_challenge: session.challenge } : {}) };
  return { issuer, subject: session.subject, session_binding: sessionBinding, email: `${session.subject}@example.test` };
}
const oauthProvider = createSyntheticYandexProvider({ origin, now: syntheticNow });
const oauth = createYandexIdAuth({ clientId: oauthProvider.clientId, redirectUri: oauthProvider.redirectUri,
  sessionSecret: randomBytes(48).toString('hex'), sessionStore: createYdbSessionStore(sql),
  fetchImpl: oauthProvider.fetchImpl, now: syntheticNow });
if (!sharedSourceRunId) for (const [name, account] of Object.entries(oauthProvider.accounts)) {
  if (name === 'newcomer' || name === 'link') continue;
  await sql`INSERT INTO fam_user_profiles (issuer, subject, user_id, school_id, role, active, first_name, last_name, class_name, city)
    VALUES ('https://login.yandex.ru', ${account.subject}, ${randomUUID()}, ${school}, ${name === 'admin' ? 'school_admin' : 'student'}, true, 'Тест', ${account.label}, '8А', 'Казань');`;
}
async function authenticateAny(req) { return authenticate(req) || await oauth.authenticate(req); }
const repository = createYdbListingsRepository(sql);
const staffScheduler = createLocalStaffScheduler({sql,repository,now:syntheticNow});
const resolveActor = createDatabaseActorResolver(sql);
const guard = createSuspensionWriteGuard({ authenticate: authenticateAny, resolveActor, repository });
const stepUp = createStepUpCookie({ secret: randomBytes(32), secure: false, now: syntheticNow });
const moderationAdvisor = process.env.FAM_RU_LOCAL_MODERATION_ADVISOR === '1'
  ? await (await import('../../moderation-lab/local-advisor.mjs')).createLocalModerationAdvisor() : null;
async function authenticateConfirmed(req) {
  const identity = await authenticateAny(req), confirmed = stepUp.read(req, identity);
  return identity && confirmed ? { ...identity, step_up_confirmed_at: confirmed } : identity;
}
// The disposable YDB VM can lag the host after sleep. Use the same clock for
// challenge issuance, cookies and protected-action freshness checks.
const listingsApi = guard(createListingsApi({ authenticate: authenticateConfirmed, resolveActor, repository, pendingImages: media, moderationAdvisor, now: syntheticNow,
  safetyKey: randomBytes(32).toString('hex'), verificationKey: randomBytes(32),
  stepUpCookie: stepUp, sendStepUpEmail: async ({ to, code }) => { mailbox.set(to, code); },
  sendRoleVerificationEmail: async ({ to, code }) => { mailbox.set(to, code); } }));
const mediaApi = guard(createMediaApi({ authenticate: authenticateAny, resolveActor, repository, pendingImages: media }));
const linkRepository = createYdbLegacyAccountLinkRepository(sql);
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'local', alg: 'ES256', use: 'sig' };
const sourceIssuer = 'https://synthetic.example.test/auth/v1';
const verifyLegacyProof = createLegacySupabaseLinkProofVerifier({ issuer: sourceIssuer, now: syntheticNow,
  resolveTrustedKey: async kid => kid === jwk.kid ? jwk : null, readChallenge: linkRepository.readProofChallenge,
  readAuthStatus: async id => id === legacyId ? { deletedAt: null, bannedUntil: null, isAnonymous: false,
  checkedAt: Math.floor(syntheticNow() / 1000) } : null });
const verifyTargetProof = createYandexLinkProofVerifier({ authenticate: authenticateConfirmed, now: syntheticNow });
const linker = createLegacyAccountLinkService({ repository: linkRepository, verifyLegacyProof,
  verifyYandexProof: verifyTargetProof, now: syntheticNow });
const linkApi = createLegacyLinkHttp({ origin, issuer: createLegacyLinkChallengeIssuer({
  authenticateTarget: authenticateConfirmed, repository: linkRepository, now: syntheticNow }), linker });
const staffDemo = createLocalStaffDemo({ sql, authenticate: authenticateAny, resolveActor, repository, schoolId: school,
  now: syntheticNow, schedulerStatus:()=>staffScheduler.status() });
const localDatabaseReady = createLocalDatabaseReadiness(async signal => {
  const result = await sql`SELECT user_id FROM fam_user_profiles LIMIT 1;`.signal(signal);
  return Array.isArray(result?.[0]);
});
// This loopback-only harness supplies a fictional delivery context. No token
// is sent to Postbox, and the synthetic mail sink never uses it.
const previewListingsApi = req => listingsApi(req, { token: { access_token: 'synthetic-local-mail-only' } });
const handler = createRequestHandler({ listingsApi: previewListingsApi, mediaApi, legacyLinkApi: linkApi, getReadiness: async () => ({
  mode: 'local-synthetic', ready: false,
  services: { database: await localDatabaseReady(), auth: 'synthetic-only', objectStorage: syntheticS3 ? 'loopback-s3' : 'memory-only' } }) });
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== `${host}:${port}`) { res.writeHead(403); return res.end(); }
    const url = new URL(req.url, origin);
    if (url.pathname === '/local-build' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end(previewRevision);
    }
    if (url.pathname === '/local-ready' && req.method === 'GET') {
      if (!await localDatabaseReady()) {
        res.writeHead(503, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        return res.end('Локальная база недоступна. Перезапустите стенд.');
      }
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end(runId);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== origin) { res.writeHead(403); return res.end(); }
    if (req.method === 'GET' && ['/local-tools', '/local-tools.css'].includes(url.pathname)) {
      const css = url.pathname.endsWith('.css');
      const body = await readFile(new URL(css ? 'tools.css' : 'tools.html', import.meta.url));
      res.writeHead(200, { 'content-type': css ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
      return res.end(body);
    }
    if (url.pathname === '/local-staff') return await staffDemo(req, res);
    if (req.method === 'GET' && ['/local-link', '/local-link-demo.js'].includes(url.pathname)) {
      const file = url.pathname === '/local-link' ? 'link-demo.html' : 'link-demo.js';
      const content = await readFile(new URL(file, import.meta.url));
      res.writeHead(200, { 'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
        'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'" });
      return res.end(content);
    }
    if (req.method === 'POST' && ['/local-link/authorize', '/local-link/source-proof'].includes(url.pathname)) {
      const identity = await authenticateConfirmed(req);
      const token = /(?:^|;\s*)fam_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      const session = sessions.get(token);
      if (!identity || identity.issuer !== 'https://login.yandex.ru' || identity.subject !== linkSubject || !identity.step_up_confirmed_at) {
        res.writeHead(403); return res.end();
      }
      let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 1024) { res.writeHead(413); return res.end(); } }
      let input; try { input = JSON.parse(raw); } catch { res.writeHead(400); return res.end(); }
      if (!/^[a-f0-9]{64}$/.test(input?.challengeId || '')) { res.writeHead(400); return res.end(); }
      const rows = (await sql`SELECT user_id FROM fam_legacy_migration_challenges WHERE challenge_id = ${input.challengeId}
        AND issuer = 'https://login.yandex.ru' AND subject = ${linkSubject} AND consumed = false AND expires_at > CurrentUtcTimestamp();`)[0];
      if (rows.length !== 1 || rows[0].user_id !== legacyId) { res.writeHead(403); return res.end(); }
      if (url.pathname === '/local-link/authorize') {
        if (!session || session.subject !== 'link') { res.writeHead(403); return res.end(); }
        session.challenge = input.challengeId;
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end('{"ok":true}');
      }
      // This credential and signer exist only in the loopback synthetic demo.
      const supplied = Buffer.from(typeof input.password === 'string' ? input.password : '');
      const expected = Buffer.from('synthetic-only');
      if ((session?.challenge !== input.challengeId && identity.link_challenge !== input.challengeId)
          || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        res.writeHead(403); return res.end();
      }
      // The local VM clock may lead the host. Never backdate the source login.
      const challenge = await linkRepository.readProofChallenge(input.challengeId);
      for (let i = 0; challenge && Math.floor(syntheticNow() / 1000) < challenge.issuedAtSeconds && i < 150; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!challenge || Math.floor(syntheticNow() / 1000) < challenge.issuedAtSeconds) { res.writeHead(503); return res.end(); }
      const seconds = Math.floor(syntheticNow() / 1000), encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
      const payload = `${encode({ alg: 'ES256', kid: 'local', typ: 'JWT' })}.${encode({ iss: sourceIssuer, aud: 'authenticated',
        role: 'authenticated', is_anonymous: false, sub: legacyId, session_id: '55555555-5555-4555-8555-555555555555',
        iat: seconds, exp: seconds + 600, amr: [{ method: 'password', timestamp: seconds }] })}`;
      const proof = `${payload}.${sign('sha256', Buffer.from(payload), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ ok: true, proof }));
    }
    async function sendOAuth(result) {
      res.writeHead(result.status, result.headers);
      return res.end(result.body === null ? undefined : JSON.stringify(result.body));
    }
    if (url.pathname === '/local-oauth/start' && req.method === 'GET') {
      const result = await oauth.handle({ method: 'GET', url: '/auth/yandex/start', headers: req.headers });
      const authorization = new URL(result.headers.location);
      result.headers.location = '/local-oauth/authorize?' + authorization.searchParams;
      const localToken = /(?:^|;\s*)fam_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      if (localToken) {
        sessions.delete(localToken);
        result.headers['set-cookie'] = [result.headers['set-cookie'],
          'fam_local=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'];
      }
      return sendOAuth(result);
    }
    if (url.pathname === '/local-oauth/authorize' && req.method === 'GET') {
      if (!oauthProvider.validRequest(url.searchParams)) { res.writeHead(400); return res.end(); }
      // Only validated base64url and fixed account names enter the page.
      const fields = ['state','code_challenge'].map(key =>
        '<input type="hidden" name="' + key + '" value="' + url.searchParams.get(key) + '">').join('');
      // Fixed values are reconstructed on POST; no URL is interpolated into HTML.
      const buttons = Object.entries(oauthProvider.accounts).map(([key, account]) =>
        '<button name="account" value="' + key + '">' + account.label + '</button>').join(' ');
      res.writeHead(200, { 'content-type':'text/html; charset=utf-8', 'cache-control':'no-store',
        'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
      return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><h1>Тестовый Яндекс ID</h1><p>Все данные остаются на стенде.</p><form method="post" action="/local-oauth/authorize">' + fields + buttons + '</form></html>');
    }
    if (url.pathname === '/local-oauth/authorize' && req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 1024) { res.writeHead(413); return res.end(); } }
      const params = new URLSearchParams(body);
      params.set('client_id', oauthProvider.clientId); params.set('redirect_uri', oauthProvider.redirectUri);
      params.set('response_type', 'code'); params.set('code_challenge_method', 'S256');
      const target = oauthProvider.authorize(params, params.get('account'));
      if (!target) { res.writeHead(400); return res.end(); }
      res.writeHead(303, { location: target, 'cache-control':'no-store' }); return res.end();
    }
    if (url.pathname === '/auth/yandex/callback' && req.method === 'GET') return sendOAuth(await oauth.handle(req));
    if (url.pathname === '/auth/yandex/logout' && req.method === 'POST' && !/\bfam_local=/.test(req.headers.cookie || ''))
      return sendOAuth(await oauth.handle(req));
    if (url.pathname === '/auth/yandex/start' && req.method === 'GET' && url.searchParams.has('link_challenge')) {
      const result = await oauth.handle(req);
      if (result.status === 302) {
        const authorization = new URL(result.headers.location);
        result.headers.location = '/local-oauth/authorize?' + authorization.searchParams;
        const localToken = /(?:^|;\s*)fam_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        if (localToken) {
          sessions.delete(localToken);
          result.headers['set-cookie'] = [result.headers['set-cookie'],
            'fam_local=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'];
        }
      }
      return sendOAuth(result);
    }
    if (url.pathname === '/auth/yandex/start' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
      const extra = [...demoIdentities].map(([subject, label]) =>
        `<button name="account" value="${subject}">Тестовый аккаунт №${label}</button>`).join(' ');
      return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Локальный вход</title><h1>Синтетический вход</h1><p>Только для локального стенда.</p><p><a href="/local-oauth/start">Войти через тестовый Яндекс ID</a></p><form method="post" action="/local-session"><button name="account" value="student">Ученик</button> <button name="account" value="second">Второй ученик</button> <button name="account" value="admin">Администратор</button> <button name="account" value="council">Ученический совет</button> <button name="account" value="new">Новый пользователь</button> ' + extra + '</form><form method="post" action="/local-identities"><button>Создать ещё один тестовый аккаунт</button></form><p><a href="/local-mail">Локальная тестовая почта текущего аккаунта</a></p><p><a href="/local-staff">Проверка штаба (администратор)</a></p><p><a href="/local-tools">Все тестовые сценарии</a></p></html>');
    }
    if (url.pathname === '/local-identities' && req.method === 'POST') {
      if (demoIdentities.size >= 20) { res.writeHead(409); return res.end('Достигнут лимит тестовых аккаунтов'); }
      const subject = 'demo-' + randomBytes(16).toString('hex');
      demoIdentities.set(subject, demoIdentities.size + 1);
      res.writeHead(303, { location: '/auth/yandex/start', 'cache-control': 'no-store' }); return res.end();
    }
    if (url.pathname === '/local-session' && req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 128) { res.writeHead(413); return res.end(); } }
      const form = new URLSearchParams(body);
      const subject = form.get('account');
      const returnTo = form.get('return_to') || '/';
      // Only fixed in-app views may be selected by the local scenario launcher.
      if (!['/', '/#favorites', '/#messages', '/#profile', '/#afisha', '/#notifications', '/#create-listing', '/#propose-idea', '/#moderation', '/local-staff', '/local-tools'].includes(returnTo)) { res.writeHead(400); return res.end(); }
      if (!Object.hasOwn(accounts, subject || '') && !demoIdentities.has(subject) && !['new', 'link'].includes(subject)) { res.writeHead(400); return res.end(); }
      for (const [key, session] of sessions) if (session.expires < Date.now()) sessions.delete(key);
      if (sessions.size >= 100) { res.writeHead(503); return res.end(); }
      const oldToken = /(?:^|;\s*)fam_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
      if (oldToken) sessions.delete(oldToken);
      const logout = await oauth.handle({ method:'POST', url:'/auth/yandex/logout', headers:req.headers });
      if (logout.status !== 204) { res.writeHead(503); return res.end(); }
      const token = randomBytes(32).toString('hex'); sessions.set(token, { subject, expires: Date.now() + 3600000 });
      res.writeHead(303, { location: returnTo, 'cache-control': 'no-store', 'set-cookie': [
        `fam_local=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`, logout.headers['set-cookie']] }); return res.end();
    }
    if (url.pathname === '/local-mail' && req.method === 'GET') {
      const identity = await authenticateAny(req);
      const code = identity && mailbox.get(identity.email);
      res.writeHead(code ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(code ? `Тестовый код: ${code}` : 'Нет тестовых писем');
    }
    if (url.pathname === '/auth/yandex/logout' && req.method === 'POST') {
      const token = /(?:^|;\s*)fam_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]; sessions.delete(token);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'set-cookie': 'fam_local=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); return res.end('{"ok":true}');
    }
    await handler(req, res, { token: { access_token: 'local-synthetic-only-no-external-delivery' } });
  } catch { if (!res.headersSent) res.writeHead(503); res.end(); }
});
server.listen(port, host === 'localhost' ? '127.0.0.1' : host, () => {
  // The source preview already owns the scheduler for the shared database.
  if (!sharedSourceRunId) staffScheduler.start();
  console.log(`LOCAL_SYNTHETIC_STAGING ${origin}${sharedSourceRunId ? ' (shared synthetic database)' : ''}`);
});
let stopping = false;
async function stop() { if (stopping) return; stopping = true; server.close(); await staffScheduler.stop(); media.close(); await driver.close(); }
process.once('SIGINT', stop); process.once('SIGTERM', stop);
