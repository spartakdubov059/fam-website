import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { createLegacySupabaseLinkProofVerifier } from '../app/backend/auth/legacy-supabase-link-proof.mjs';
import { createYandexIdAuth } from '../app/backend/auth/yandex-id.mjs';
import { createYdbSessionStore } from '../app/backend/auth/ydb-session-store.mjs';
import { createStepUpCookie } from '../app/backend/auth/step-up-cookie.mjs';
import { createRequestHandler } from '../app/backend/server.mjs';
import { prepareSyntheticProfileBatch } from './synthetic-profile-stage-ydb.mjs';
import { createPostgresLegacyAuthStatusReader } from './legacy-auth-status-reader.mjs';
import { createYdbLegacyAccountLinkRepository } from './legacy-account-link-ydb.mjs';
import { createLegacyLinkRuntime } from '../app/backend/services/legacy-link-runtime.mjs';

// Synthetic signed source token, synthetic target session and disposable YDB.
const userId = `edededed-eded-4ded-8ded-edededed${randomBytes(2).toString('hex')}`;
let challengeId;
let clockOffset=0;
const syntheticNow=()=>Date.now()+clockOffset;
const subject = String(randomBytes(6).readUIntBE(0, 6));
const issuer = 'https://synthetic.supabase.co/auth/v1';
const source = { id: userId, school_id: 'lyceum_3', role: 'student', active: true, first_name: 'Synthetic',
  last_name: 'Migration', class_name: '7А', city: null, avatar_url: null, person_type: 'student',
  staff_position: null, staff_verification_status: 'not_required' };
const prepared = prepareSyntheticProfileBatch([source]); assert.equal(prepared.ok, true);
const version = prepared.profiles[0].profile_version;
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const key = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'synthetic-key', alg: 'ES256', use: 'sig' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function createToken() {
  const seconds = Math.floor(syntheticNow() / 1000);
  const payload = `${encode({ alg: 'ES256', kid: key.kid, typ: 'JWT' })}.${encode({ iss: issuer, aud: 'authenticated',
    role: 'authenticated', is_anonymous: false, sub: userId, session_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    iat: seconds, exp: seconds + 600, amr: [{ method: 'password', timestamp: seconds }] })}`;
  return `${payload}.${sign('sha256', Buffer.from(payload), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const endpoint = process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT || 'grpc://127.0.0.1:2136/local';
if (!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint)) throw Error('Disposable loopback YDB required');
const driver = new Driver(endpoint, { 'ydb.sdk.enable_discovery': false });
let server, linkRuntime, createdSchool = false;
try {
  await driver.ready();
  const sql = query(driver), repository = createYdbLegacyAccountLinkRepository(sql);
  const clock=(await sql`SELECT CurrentUtcTimestamp() AS server_time;`)[0][0];
  clockOffset=new Date(clock.server_time).getTime()-Date.now();
  assert.ok(Number.isFinite(clockOffset),'synthetic database clock required');
  const existingSchool=(await sql`SELECT id FROM fam_schools WHERE id = 'lyceum_3';`)[0];
  assert.ok(existingSchool.length<=1);
  if(!existingSchool.length){
    await sql`INSERT INTO fam_schools (id, name, city) VALUES ('lyceum_3', 'Synthetic school', NULL);`;
    createdSchool=true;
  }
  await sql`UPSERT INTO fam_school_bootstrap_seals (school_id, sealed_at) VALUES ('lyceum_3', CurrentUtcTimestamp());`;
  await sql`INSERT INTO fam_legacy_migration_profiles (user_id, profile_version, ready, link_eligible, school_id, role, active,
    first_name, last_name, class_name, person_type, staff_verification_status)
    VALUES (${userId}, ${version}, true, true, 'lyceum_3', 'student', true, 'Synthetic', 'Migration', '7А', 'student', 'not_required');`;
  const auth = createYandexIdAuth({ clientId: 'synthetic-client', redirectUri: 'https://fam.example/auth/yandex/callback',
    sessionStore: createYdbSessionStore(sql), sessionSecret: 'synthetic-session-secret-with-at-least-32-bytes', now:syntheticNow, fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) }
      : { ok: true, json: async () => ({ id: subject, client_id: 'synthetic-client' }) } });
  const stepUp = createStepUpCookie({ secret: 'synthetic-step-up-secret-with-at-least-32-bytes',now:syntheticNow });
  async function session(challenge) {
    const start = await auth.handle({ method: 'GET', url: `/auth/yandex/start${challenge ? `?link_challenge=${challenge}` : ''}`, headers: {} });
    const state = new URL(start.headers.location).searchParams.get('state');
    const callback = await auth.handle({ method: 'GET', url: `/auth/yandex/callback?${new URLSearchParams({ state, code: 'synthetic' })}`,
      headers: { cookie: start.headers['set-cookie'].split(';', 1)[0] } });
    return callback.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session=')).split(';', 1)[0];
  }
  // The actual YDB store must reject a copied cookie immediately after logout.
  const revokedSession = await session();
  assert.ok(await auth.authenticate({ method: 'GET', headers: { cookie: revokedSession } }));
  const logout = await auth.handle({ method: 'POST', url: '/auth/yandex/logout',
    headers: { cookie: revokedSession, origin: 'https://fam.example' } });
  assert.equal(logout.status, 204);
  assert.equal(await auth.authenticate({ method: 'GET', headers: { cookie: revokedSession } }), null);
  const initialSession = await session();
  const stepUpCookie = stepUp.issue(await auth.authenticate({ method: 'GET', headers: { cookie: initialSession } })).setCookie.split(';', 1)[0];
  const initialCookie = `${initialSession}; ${stepUpCookie}`;
  // HTTP server is explicitly injected and bound only to loopback.
  let handler;
  server = createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const transport = `http://127.0.0.1:${server.address().port}`, origin = 'https://fam.example';
  const post = (path, body, cookie, requestOrigin = origin) => fetch(`${transport}/api/v1/account-link/${path}`, {
    method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  // Synthetic PostgreSQL adapter; no connection to Supabase is made.
  const readAuthStatus = createPostgresLegacyAuthStatusReader({ now:syntheticNow,pool: { async connect() {
    return { async query(statement, values) {
      if (statement.includes('FROM auth.users')) return { rows: values[0] === userId
        ? [{ id: userId, deleted_at: null, banned_until: null, is_anonymous: false }] : [] };
      return { rows: [] };
    }, release() {} };
  } } });
  const verifyLegacyProof = createLegacySupabaseLinkProofVerifier({ issuer, resolveTrustedKey: async kid => kid === key.kid ? key : null,
    readChallenge: repository.readProofChallenge, readAuthStatus,now:syntheticNow });
  // Exercise the same composition used by the application, with no external
  // connections or credentials. The pool exposes only the synthetic status.
  class SyntheticPool {
    on() {}
    async connect() { return { async query(statement, values) {
      if (statement.includes('FROM auth.users')) return { rows: values[0] === userId
        ? [{ id: userId, deleted_at: null, banned_until: null, is_anonymous: false }] : [] };
      return { rows: [] };
    }, release() {} }; }
    async end() {}
  }
  linkRuntime = createLegacyLinkRuntime({ env: { FAM_RU_LEGACY_LINK_ENABLED: '1', FAM_RU_LEGACY_LINK_ISSUER: issuer,
    FAM_RU_LEGACY_LINK_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1/synthetic',
    FAM_RU_YANDEX_REDIRECT_URI: origin+'/auth/yandex/callback' }, sql, authenticate: auth.authenticate,
    stepUpCookie: stepUp, Pool: SyntheticPool,now:syntheticNow, fetchImpl: async url => {
      assert.equal(url, issuer+'/.well-known/jwks.json');
      return new Response(JSON.stringify({ keys: [key] }), { headers: { 'content-type': 'application/json' } });
    } });
  handler = createRequestHandler({ legacyLinkApi: linkRuntime.handle });
  assert.equal((await post('challenge', { legacyUserId: userId }, initialCookie, 'https://attacker.example')).status, 403);
  assert.equal((await post('challenge', { legacyUserId: userId }, initialSession)).status, 403, 'OAuth alone cannot issue a challenge');
  const attempts = await Promise.all([post('challenge', { legacyUserId: userId }, initialCookie),
    post('challenge', { legacyUserId: userId }, initialCookie)]);
  const successful = attempts.filter(response => response.status === 200);
  assert.equal(successful.length, 1, 'only one concurrent challenge may hold the target lock');
  challengeId = (await successful[0].json()).challengeId;
  const linkedSession = await session(challengeId);
  const oldConfirmation = `${linkedSession}; ${stepUpCookie}`;
  assert.equal(stepUp.read({ headers: { cookie: oldConfirmation } },
    await auth.authenticate({ method: 'GET', headers: { cookie: linkedSession } })), null,
    'confirmation from the previous session must not be accepted');
  // Simulate fresh step-up for the new target session after the OAuth redirect.
  const linkedConfirmation = stepUp.issue(await auth.authenticate({ method: 'GET',
    headers: { cookie: linkedSession } })).setCookie.split(';', 1)[0];
  const linkedCookie = `${linkedSession}; ${linkedConfirmation}`;
  const challenge = await repository.readProofChallenge(challengeId);
  assert.ok(challenge, 'issued challenge must be readable');
  // The disposable VM clock can lead the host by a few seconds. Wait for
  // the issuance time instead of relaxing the proof freshness requirement.
  for (let i = 0; i < 150 && Math.floor(syntheticNow() / 1000) < challenge.issuedAtSeconds; i++) await delay(100);
  const token = createToken();
  assert.ok(await verifyLegacyProof(token, challengeId), `signed source proof rejected: issued ${challenge.issuedAtSeconds}, token ${Math.floor(Date.now()/1000)}`);
  assert.equal((await post('confirm', { challengeId, legacyProof: token }, initialCookie)).status, 403, 'unbound target session rejected');
  assert.equal((await post('confirm', { challengeId, legacyProof: token }, linkedCookie)).status, 200);
  assert.equal((await post('confirm', { challengeId, legacyProof: token }, linkedCookie)).status, 403);
  const linked = (await sql`SELECT user_id FROM fam_user_profiles WHERE issuer='https://login.yandex.ru' AND subject=${subject};`)[0];
  assert.deepEqual(linked.map(row => row.user_id), [userId]);
  console.log('YDB_SIGNED_ACCOUNT_LINK_PASS: HTTP origin, signed step-up and source login, atomic link and replay refusal');
} finally { await linkRuntime?.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } try { if(createdSchool) await query(driver)`DELETE FROM fam_schools WHERE id = 'lyceum_3';`; } finally { await driver.close(); } }
