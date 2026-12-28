import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Only against the disposable loopback staging server.
import assert from 'node:assert/strict';
const cookies = new Map();
async function request(path, body, type = 'application/json') {
  const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
    headers: { ...(cookies.size ? { cookie: [...cookies].map(([k,v])=>k+'='+v).join('; ') } : {}),
      ...(body === undefined ? {} : { origin, 'content-type': type }) },
    body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0], separator = pair.indexOf('=');
    const name = pair.slice(0, separator), value = pair.slice(separator + 1);
    if (!value || /Max-Age=0(?:;|$)/i.test(cookie)) cookies.delete(name); else cookies.set(name, value);
  }
  return response;
}
async function confirmEmail() {
  const step = '/api/v1/me/step-up/email';
  let sent = await request(step, { action: 'send' });
  if (sent.status === 429) {
    const result = await sent.json();
    assert.equal(result.error, 'email_send_cooldown');
    assert.ok(Number.isInteger(result.retry_after_seconds) && result.retry_after_seconds > 0 && result.retry_after_seconds <= 60);
    await new Promise(resolve => setTimeout(resolve, (result.retry_after_seconds + 1) * 1000));
    sent = await request(step, { action: 'send' });
  }
  assert.equal(sent.status, 200);
  const code = /\d{6}/.exec(await (await request('/local-mail')).text())?.[0];
  assert.ok(code);
  assert.equal((await request(step, { action: 'verify', code })).status, 200);
}
assert.equal((await request('/local-session', 'account=link', 'application/x-www-form-urlencoded')).status, 303);
const path = '/api/v1/account-link', legacyUserId = 'edededed-eded-4ded-8ded-edededed4444';
assert.equal((await request(path + '/challenge', { legacyUserId })).status, 403);
await confirmEmail();
const challenge = await request(path + '/challenge', { legacyUserId });
assert.equal(challenge.status, 200);
const { challengeId } = await challenge.json();
// Exercise the actual OAuth state/PKCE handler and a new session, as the UI does.
const start = await request('/auth/yandex/start?link_challenge=' + challengeId);
assert.equal(start.status, 302);
const authorization = new URL(start.headers.get('location'), origin);
assert.equal(authorization.pathname, '/local-oauth/authorize');
const consent = await request(authorization.pathname, new URLSearchParams({
  state: authorization.searchParams.get('state'), code_challenge: authorization.searchParams.get('code_challenge'),
  account: 'link' }).toString(), 'application/x-www-form-urlencoded');
assert.equal(consent.status, 303);
const callback = new URL(consent.headers.get('location'));
const completed = await request(callback.pathname + callback.search);
assert.equal(completed.status, 303);
assert.equal(completed.headers.get('location'), '/');
assert.equal((await request(path + '/confirm', { challengeId, legacyProof: 'synthetic-invalid-token' })).status, 403);
await confirmEmail();
const proofResponse = await request('/local-link/source-proof', { challengeId, password: 'synthetic-only' });
assert.equal(proofResponse.status, 200);
const { proof: legacyProof } = await proofResponse.json();
assert.equal((await request(path + '/confirm', { challengeId, legacyProof })).status, 200);
assert.equal((await request(path + '/confirm', { challengeId, legacyProof })).status, 403);
const profile = await request('/api/v1/me');
assert.equal(profile.status, 200);
assert.equal((await profile.json()).profile.id, legacyUserId);
console.log('LOCAL_LINK_SMOKE_PASS: OAuth PKCE, new-session confirmation, linked UUID and replay refusal');
