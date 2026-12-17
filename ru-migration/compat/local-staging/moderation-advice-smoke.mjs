import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Requires a fresh loopback staging server with FAM_RU_LOCAL_MODERATION_ADVISOR=1.
import assert from 'node:assert/strict';
async function post(path, body, cookie, type = 'application/json') {
  return fetch(origin + path, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': type,
    ...(cookie ? { cookie } : {}) }, body: type === 'application/json' ? JSON.stringify(body) : body });
}
async function login(account) {
  const response = await post('/local-session', `account=${account}`, null, 'application/x-www-form-urlencoded');
  assert.equal(response.status, 303); return response.headers.getSetCookie()[0].split(';', 1)[0];
}
const student = await login('student'), admin = await login('admin');
const listing = await post('/api/v1/listings', { title: 'Обмен учебником', description: 'Предлагаю обменяться учебниками.', category: 'Учёба' }, student);
assert.equal(listing.status, 201); const { id } = await listing.json();
assert.equal((await post('/api/v1/moderation/advice', { kind: 'listing', id }, student)).status, 403);
const advice = await post('/api/v1/moderation/advice', { kind: 'listing', id }, admin);
assert.equal(advice.status, 200); const result = await advice.json();
assert.equal(result.advisory_only, true); assert.equal(Object.keys(result.advice.scores).length, 5);
assert.equal((await post('/api/v1/moderation/advice', { kind: 'listing', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }, admin)).status, 404);
const queue = await fetch(origin + '/api/v1/listings/moderation', { headers: { cookie: admin } });
assert.ok((await queue.json()).listings.some(item => item.id === id), 'advice must leave listing pending');
console.log('LOCAL_MODERATION_ADVICE_PASS: real local model, school authorization and no automatic publication');
