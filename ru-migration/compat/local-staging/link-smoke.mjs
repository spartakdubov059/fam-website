import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Only against the disposable loopback staging server.
import assert from 'node:assert/strict';
let cookie = '';
async function request(path, body, type = 'application/json') {
  const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { origin, 'content-type': type }) },
    body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
  const setCookie = response.headers.getSetCookie();
  if (setCookie.length) cookie = [...(cookie ? [cookie] : []), ...setCookie.map(value => value.split(';', 1)[0])].join('; ');
  return response;
}
assert.equal((await request('/local-link')).status, 200);
assert.equal((await request('/local-session', 'account=link', 'application/x-www-form-urlencoded')).status, 303);
const path = '/api/v1/account-link';
const legacyUserId = 'edededed-eded-4ded-8ded-edededed4444';
assert.equal((await request(`${path}/challenge`, { legacyUserId })).status, 403);
const step = '/api/v1/me/step-up/email';
assert.equal((await request(step, { action: 'send' })).status, 200);
const code = /\d{6}/.exec(await (await request('/local-mail')).text())?.[0];
assert.ok(code);
assert.equal((await request(step, { action: 'verify', code })).status, 200);
const challenge = await request(`${path}/challenge`, { legacyUserId });
assert.equal(challenge.status, 200);
const { challengeId } = await challenge.json();
assert.equal((await request('/local-link/authorize', { challengeId })).status, 200);
assert.equal((await request('/local-link/source-proof', { challengeId, password: 'wrong' })).status, 403);
const proofResponse = await request('/local-link/source-proof', { challengeId, password: 'synthetic-only' });
assert.equal(proofResponse.status, 200);
const { proof: legacyProof } = await proofResponse.json();
assert.equal((await request(`${path}/confirm`, { challengeId, legacyProof })).status, 200);
assert.equal((await request(`${path}/confirm`, { challengeId, legacyProof })).status, 403);
const profile = await request('/api/v1/me');
assert.equal(profile.status, 200);
assert.equal((await profile.json()).profile.id, legacyUserId);
console.log('LOCAL_LINK_SMOKE_PASS: email step-up, source proof, HTTP link, replay refusal and preserved UUID');
