import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTestYandexAuth as createYandexIdAuth } from './helpers/yandex-test-auth.mjs';
import { createStepUpCookie } from '../auth/step-up-cookie.mjs';

function cookiePair(header) { return header.split(';', 1)[0]; }
function cookieValue(header) { return decodeURIComponent(cookiePair(header).split('=').slice(1).join('=')); }
function callbackRequest(state, stateCookie, code = 'synthetic-code') {
  return { method: 'GET', url: `/auth/yandex/callback?${new URLSearchParams({ state, code })}`, headers: { cookie: stateCookie } };
}

test('a step-up from one login cannot authorize another session of the same account', async () => {
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback',
    sessionSecret: 'test-session-secret-with-32-bytes-minimum',
    fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) }
      : { ok: true, json: async () => ({ id: '123456789', client_id: 'client' }) } });
  async function login() {
    const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
    const response = await auth.handle(callbackRequest(new URL(start.headers.location).searchParams.get('state'), cookiePair(start.headers['set-cookie'])));
    const session = response.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session='));
    return auth.authenticate({ method: 'GET', headers: { cookie: cookiePair(session) } });
  }
  const first = await login(), second = await login();
  assert.equal(first.subject, second.subject);
  assert.notEqual(first.session_binding, second.session_binding);
  const stepUp = createStepUpCookie({ secret: 'test-step-up-secret-with-32-bytes-minimum' });
  const request = { headers: { cookie: cookiePair(stepUp.issue(first).setCookie) } };
  assert.ok(stepUp.read(request, first));
  assert.equal(stepUp.read(request, second), null);
});

test('Yandex ID login uses server-side PKCE, checks client identity, and issues only a short HttpOnly session', async () => {
  let currentTime = 1_800_000_000_000;
  const fetchCalls = [];
  const auth = createYandexIdAuth({ clientId: 'synthetic-client', redirectUri: 'https://fam.example/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum', now: () => currentTime,
    fetchImpl: async (url, options = {}) => {
      fetchCalls.push({ url: String(url), options });
      if (String(url) === 'https://oauth.yandex.ru/token') return { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'temporary-yandex-access-token', expires_in: 3600 }) };
      if (String(url) === 'https://login.yandex.ru/info?format=json') return { ok: true, json: async () => ({ id: '123456789', client_id: 'synthetic-client', default_email: 'student@example.test' }) };
      throw new Error('unexpected external URL');
    },
  });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  assert.equal(start.status, 302);
  const authorization = new URL(start.headers.location);
  assert.equal(authorization.origin, 'https://oauth.yandex.ru');
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorization.searchParams.get('scope'), 'login:info login:email');
  assert.equal(authorization.searchParams.has('force_confirm'), false);
  const stateCookie = cookiePair(start.headers['set-cookie']);
  assert.match(start.headers['set-cookie'], /^__Host-fam_ru_oauth_state=/);
  assert.match(start.headers['set-cookie'], /; Path=\/(?:;|$)/);
  assert.match(start.headers['set-cookie'], /; Secure(?:;|$)/);
  assert.doesNotMatch(start.headers['set-cookie'], /Domain=/i);
  const state = authorization.searchParams.get('state');
  const planted = await auth.handle(callbackRequest(state, stateCookie.replace('__Host-fam_ru_oauth_state=', 'fam_ru_oauth_state=')));
  assert.equal(planted.headers.location, '/?auth_error=authorization_failed');
  assert.equal(fetchCalls.length, 0, 'unprefixed state cookies cannot authorize a production callback');
  const callback = await auth.handle(callbackRequest(state, stateCookie));
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.location, '/');
  assert.equal(fetchCalls.length, 2);
  assert.ok(fetchCalls.every(call => call.options.redirect === 'error'), 'credentials must not follow redirects');
  assert.match(fetchCalls[0].options.body.toString(), /code_verifier=/);
  assert.equal(new URL(fetchCalls[1].url).search, '?format=json', 'the OAuth token never appears in a URL');
  assert.equal(fetchCalls[1].options.headers.authorization, 'OAuth temporary-yandex-access-token');
  const sessionCookie = callback.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session='));
  assert.match(sessionCookie, /^__Host-fam_ru_session=/);
  assert.match(sessionCookie, /Path=\//);
  assert.doesNotMatch(sessionCookie, /Domain=/i);
  assert.match(sessionCookie, /HttpOnly/);
  assert.match(sessionCookie, /Secure/);
  assert.match(sessionCookie, /SameSite=Lax/);
  assert.equal(sessionCookie.includes('temporary-yandex-access-token'), false);
  assert.equal(sessionCookie.includes('student@example.test'), false, 'email is encrypted in the HttpOnly session cookie');
  const identity = await auth.authenticate({ method: 'GET', headers: { cookie: cookiePair(sessionCookie) } });
  assert.match(identity.session_binding, /^[a-f0-9]{64}$/);
  assert.deepEqual(identity, { issuer: 'https://login.yandex.ru', subject: '123456789', session_binding: identity.session_binding, email: 'student@example.test', authenticated_at: null, session_issued_at: 1_800_000_000 });
  assert.deepEqual(await auth.authenticate({ method: 'POST', headers: { cookie: cookiePair(sessionCookie), origin: 'https://fam.example' } }), identity);
  assert.equal(await auth.authenticate({ method: 'POST', headers: { cookie: cookiePair(sessionCookie), origin: 'https://attacker.example' } }), null);
  assert.equal(await auth.authenticate({ method: 'POST', headers: { cookie: cookiePair(sessionCookie) } }), null, 'unsafe cookie requests require an Origin header');
  currentTime += 3_601_000;
  assert.equal(await auth.authenticate({ method: 'GET', headers: { cookie: cookiePair(sessionCookie) } }), null, 'session expires after one hour');
});

test('sensitive-action reauthentication requests explicit Yandex account confirmation', async () => {
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum',
    fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'token' }) }
      : { ok: true, json: async () => ({ id: '123456789', client_id: 'client' }) } });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start?reauth=1', headers: {} });
  const authorize = new URL(start.headers.location);
  assert.equal(authorize.searchParams.get('force_confirm'), 'yes');
  assert.match(start.headers['set-cookie'], /HttpOnly/);
  const callback = await auth.handle(callbackRequest(authorize.searchParams.get('state'), cookiePair(start.headers['set-cookie'])));
  const session = callback.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session='));
  const identity = await auth.authenticate({ method: 'GET', headers: { cookie: cookiePair(session) } });
  assert.equal(identity.authenticated_at, null, 'a consent prompt is not an authentication timestamp');
  assert.equal(Object.hasOwn(identity, 'step_up_confirmed_at'), false);
});

test('Yandex OAuth link reauthentication binds the pending challenge into its signed session',async()=>{
  const challenge='a'.repeat(64),auth=createYandexIdAuth({clientId:'client',redirectUri:'https://fam.example/auth/yandex/callback',
    sessionSecret:'test-session-secret-with-32-bytes-minimum',now:()=>1_800_000_000_000,
    fetchImpl:async url=>String(url)==='https://oauth.yandex.ru/token'
      ?{ok:true,json:async()=>({token_type:'bearer',access_token:'temporary-token'})}
      :{ok:true,json:async()=>({id:'123456789',client_id:'client'})}});
  const start=await auth.handle({method:'GET',url:`/auth/yandex/start?link_challenge=${challenge}`,headers:{}});
  const authorization=new URL(start.headers.location);
  assert.equal(authorization.searchParams.get('force_confirm'),'yes');
  const callback=await auth.handle(callbackRequest(authorization.searchParams.get('state'),cookiePair(start.headers['set-cookie'])));
  const session=callback.headers['set-cookie'].find(value=>value.startsWith('__Host-fam_ru_session='));
  const identity=await auth.authenticate({method:'GET',headers:{cookie:cookiePair(session)}});
  assert.equal(identity.link_challenge,challenge);assert.equal(identity.subject,'123456789');
  assert.equal(identity.authenticated_at,null,'challenge binding does not claim an IdP auth_time');
  assert.equal(Object.hasOwn(await auth.authenticate({method:'GET',headers:{cookie:cookiePair(session)}}),'email'),false);
});

test('Yandex OAuth rejects malformed account-link challenges before redirecting',async()=>{
  let requests=0;
  const auth=createYandexIdAuth({clientId:'client',redirectUri:'https://fam.example/auth/yandex/callback',
    sessionSecret:'test-session-secret-with-32-bytes-minimum',fetchImpl:async()=>{requests++;throw Error('not called');}});
  const result=await auth.handle({method:'GET',url:'/auth/yandex/start?link_challenge=not-a-digest',headers:{}});
  assert.equal(result.status,400);assert.equal(result.body.error,'invalid_link_challenge');assert.equal(requests,0);
});

test('Yandex logout rejects missing and cross-origin requests', async () => {
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum' });
  const missingOrigin = await auth.handle({ method: 'POST', url: '/auth/yandex/logout', headers: {} });
  const foreignOrigin = await auth.handle({ method: 'POST', url: '/auth/yandex/logout', headers: { origin: 'https://attacker.example' } });
  assert.equal(missingOrigin.status, 403);
  assert.equal(foreignOrigin.status, 403);
  const sameOrigin = await auth.handle({ method: 'POST', url: '/auth/yandex/logout', headers: { origin: 'https://fam.example' } });
  assert.equal(sameOrigin.status, 204);
  assert.match(sameOrigin.headers['set-cookie'], /Max-Age=0/);
});

test('Yandex callback rejects missing or mismatched OAuth state before contacting Yandex', async () => {
  let requests = 0;
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'http://localhost:4178/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum', fetchImpl: async () => { requests++; throw new Error('must not contact Yandex'); } });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  const cookie = cookiePair(start.headers['set-cookie']);
  const denied = await auth.handle(callbackRequest('different-state', cookie));
  assert.equal(denied.status, 303);
  assert.equal(denied.headers.location, '/?auth_error=authorization_failed');
  assert.equal(requests, 0);
  const absentCookie = await auth.handle(callbackRequest('some-state', ''));
  assert.equal(absentCookie.status, 303);
  assert.equal(requests, 0);
});

test('Yandex profile must belong to the configured OAuth application', async () => {
  const auth = createYandexIdAuth({ clientId: 'expected-client', redirectUri: 'http://localhost:4178/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum', fetchImpl: async url =>
    String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'token' }) }
      : { ok: true, json: async () => ({ id: '12345', client_id: 'other-client' }) },
  });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  const authorization = new URL(start.headers.location);
  const result = await auth.handle(callbackRequest(authorization.searchParams.get('state'), cookiePair(start.headers['set-cookie'])));
  assert.equal(result.headers.location, '/?auth_error=authorization_failed');
  assert.equal(result.headers['set-cookie'].startsWith('fam_ru_session='), false);
});

test('localhost development keeps a non-Secure session cookie while HTTPS production uses the host-only prefix', async () => {
  const local = createYandexIdAuth({ clientId: 'client', redirectUri: 'http://localhost:4178/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum',
    fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'token' }) }
      : { ok: true, json: async () => ({ id: '123456789', client_id: 'client' }) } });
  const start = await local.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  assert.match(start.headers['set-cookie'], /^fam_ru_oauth_state=/);
  assert.match(start.headers['set-cookie'], /Path=\/auth\/yandex\/callback/);
  const state = new URL(start.headers.location).searchParams.get('state');
  const callback = await local.handle(callbackRequest(state, cookiePair(start.headers['set-cookie'])));
  const session = callback.headers['set-cookie'].find(value => value.startsWith('fam_ru_session='));
  assert.ok(session);
  assert.doesNotMatch(session, /Secure/);
  const identity = await local.authenticate({ method: 'GET', headers: { cookie: cookiePair(session) } });
  assert.equal(identity.subject, '123456789');
});

test('Yandex auth requires HTTPS off localhost and a strong session secret', () => {
  assert.throws(() => createYandexIdAuth({ clientId: 'client', redirectUri: 'http://fam.example/auth/yandex/callback', sessionSecret: 'test-session-secret-with-32-bytes-minimum' }), /HTTPS/);
  assert.throws(() => createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback', sessionSecret: 'short' }), /configuration/);
  for (const redirectUri of ['ftp://localhost/auth/yandex/callback', 'https://user:pass@fam.example/auth/yandex/callback']) {
    assert.throws(() => createYandexIdAuth({ clientId: 'client', redirectUri,
      sessionSecret: 'test-session-secret-with-32-bytes-minimum' }));
  }
});

test('logout revokes the server session, including a copied cookie', async () => {
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback',
    sessionSecret: 'test-session-secret-with-32-bytes-minimum',
    fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) }
      : { ok: true, json: async () => ({ id: '123456789', client_id: 'client' }) } });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  const callback = await auth.handle(callbackRequest(new URL(start.headers.location).searchParams.get('state'), cookiePair(start.headers['set-cookie'])));
  const copied = cookiePair(callback.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session=')));
  assert.ok(await auth.authenticate({ method: 'GET', headers: { cookie: copied } }));
  assert.equal((await auth.handle({ method: 'POST', url: '/auth/yandex/logout',
    headers: { cookie: copied, origin: 'https://attacker.example' } })).status, 403);
  assert.ok(await auth.authenticate({ method: 'GET', headers: { cookie: copied } }));
  assert.equal((await auth.handle({ method: 'POST', url: '/auth/yandex/logout',
    headers: { cookie: copied, origin: 'https://fam.example' } })).status, 204);
  assert.equal(await auth.authenticate({ method: 'GET', headers: { cookie: copied } }), null);
});

test('session store failures deny authentication and do not claim successful logout', async () => {
  let available = true;
  const store = {
    async register() { return available; },
    async isActive() { if (!available) throw Error('unavailable'); return true; },
    async revoke() { if (!available) throw Error('unavailable'); return true; },
  };
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback',
    sessionSecret: 'test-session-secret-with-32-bytes-minimum', sessionStore: store,
    fetchImpl: async url => String(url) === 'https://oauth.yandex.ru/token'
      ? { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) }
      : { ok: true, json: async () => ({ id: '123456789', client_id: 'client' }) } });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  const callback = await auth.handle(callbackRequest(new URL(start.headers.location).searchParams.get('state'), cookiePair(start.headers['set-cookie'])));
  const copied = cookiePair(callback.headers['set-cookie'].find(value => value.startsWith('__Host-fam_ru_session=')));
  available = false;
  assert.equal(await auth.authenticate({ method: 'GET', headers: { cookie: copied } }), null);
  const logout = await auth.handle({ method: 'POST', url: '/auth/yandex/logout',
    headers: { cookie: copied, origin: 'https://fam.example' } });
  assert.equal(logout.status, 503);
  assert.equal(logout.headers['set-cookie'], undefined, 'allow retry after storage recovers');
  const retry = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  const rejected = await auth.handle(callbackRequest(new URL(retry.headers.location).searchParams.get('state'), cookiePair(retry.headers['set-cookie'])));
  assert.equal(rejected.headers.location, '/?auth_error=authorization_failed');
});


test('OAuth state hides the PKCE verifier and rejects modified or expired cookies before exchange', async () => {
  let now = 1_800_000_000_000, exchanges = 0, verifier;
  const auth = createYandexIdAuth({ clientId: 'client', redirectUri: 'https://fam.example/auth/yandex/callback',
    sessionSecret: 'test-session-secret-with-32-bytes-minimum', now: () => now,
    fetchImpl: async (url, options) => {
      if (String(url) === 'https://oauth.yandex.ru/token') {
        exchanges++; verifier = options.body.get('code_verifier');
        return { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) };
      }
      return { ok: true, json: async () => ({ id: '123456789', client_id: 'client' }) };
    } });
  const start = await auth.handle({ method: 'GET', url: '/auth/yandex/start', headers: {} });
  const authorization = new URL(start.headers.location);
  const state = authorization.searchParams.get('state'), pair = cookiePair(start.headers['set-cookie']);
  const [name, value] = pair.split('=');
  const parts = value.split('.');
  assert.equal(parts[0], 'v1');
  for (const part of parts.slice(1)) assert.doesNotMatch(Buffer.from(part, 'base64url').toString('utf8'), /oauth_state|verifier/);
  const altered = [...parts];
  altered[2] = (altered[2][0] === 'A' ? 'B' : 'A') + altered[2].slice(1);
  const rejected = await auth.handle(callbackRequest(state, name + '=' + altered.join('.')));
  assert.equal(rejected.headers.location, '/?auth_error=authorization_failed');
  assert.equal(exchanges, 0);
  now += 600_000;
  const expired = await auth.handle(callbackRequest(state, pair));
  assert.equal(expired.headers.location, '/?auth_error=authorization_failed');
  assert.equal(exchanges, 0);
  now -= 600_000;
  const success = await auth.handle(callbackRequest(state, pair));
  assert.equal(success.headers.location, '/');
  assert.equal(exchanges, 1);
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), authorization.searchParams.get('code_challenge'));
  assert.ok(!value.includes(verifier), 'the verifier must not be stored in plaintext');
});
