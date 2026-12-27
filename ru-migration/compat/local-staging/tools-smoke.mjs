import assert from 'node:assert/strict';
import { origin, verifyStagingInstance } from './staging-config.mjs';

await verifyStagingInstance();
const page = await fetch(origin + '/local-tools');
assert.equal(page.status, 200);
assert.match(page.headers.get('content-security-policy'), /form-action 'self'/);
const html = await page.text();
assert.match(html, /<form method="post" action="\/local-identities">/);
assert.ok(html.includes('Создать отдельный тестовый аккаунт'));
for (const label of ['Ученик', 'Ученический совет', 'Открыть панель штаба', '/local-link', '/local-mail',
  'Открыть сайт администратором', '/local-oauth/start', '/#create-listing', '/#propose-idea', '/#moderation', '/#profile', '/#favorites', '/#messages', '/#afisha', '/#notifications'])
  assert.ok(html.includes(label));
assert.equal((await fetch(origin + '/local-tools.css')).status, 200);
const oauth = await fetch(origin + '/local-oauth/start', { redirect: 'manual' });
assert.equal(oauth.status, 302);
assert.match(oauth.headers.get('location'), /^\/local-oauth\/authorize\?/);

async function login(account, returnTo, requestOrigin = origin) {
  return fetch(origin + '/local-session', { method: 'POST', redirect: 'manual',
    headers: { origin: requestOrigin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ account, return_to: returnTo }) });
}
assert.equal((await login('admin', 'https://other.invalid')).status, 400);
assert.equal((await login('student', '//other.invalid/#messages')).status, 400);
assert.equal((await login('student', '/#unknown')).status, 400);
assert.equal((await login('admin', '/local-staff', 'https://other.invalid')).status, 403);
for (const view of ['/#create-listing', '/#propose-idea', '/#moderation', '/#profile', '/#favorites', '/#messages', '/#afisha', '/#notifications']) {
  const response = await login('student', view);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), view);
}
for (const [account, expected] of [['admin', 200], ['student', 403]]) {
  const response = await login(account, '/local-staff');
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/local-staff');
  const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.equal((await fetch(origin + '/local-staff', { headers: { cookie } })).status, expected);
}
console.log('LOCAL_TOOLS_SMOKE_PASS: role switching, safe redirects, staff permissions');
