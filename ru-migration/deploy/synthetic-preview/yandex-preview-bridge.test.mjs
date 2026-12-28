import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { createSyntheticPreview } from './server.mjs';

test('opt-in Yandex login creates isolated preview sessions and checks both cookies', async () => {
  const reserve = createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => reserve.once('listening', resolve));
  const port = reserve.address().port;
  await new Promise(resolve => reserve.close(resolve));
  const origin = 'http://127.0.0.1:' + port, token = randomBytes(32).toString('base64url');
  const authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const fetchImpl = async (url, options) => {
    if (url === 'https://oauth.yandex.ru/token') {
      assert.ok(options.body.get('code_verifier'));
      return Response.json({ token_type:'bearer', access_token:'synthetic-token' });
    }
    assert.equal(url, 'https://login.yandex.ru/info?format=json');
    return Response.json({ client_id:'test-client', id:'123456789', default_email:'ignored@example.org' });
  };
  const server = createSyntheticPreview({ origin, accessToken:token, seed:false,
    yandexConfig:{ clientId:'test-client', sessionSecret:'s'.repeat(48), fetchImpl } });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  const call = (path, { cookie = '', method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = request(origin + path, { method, headers:{ authorization, origin, ...(cookie ? { cookie } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => {
        const h = new Headers();
        for (const [key,value] of Object.entries(res.headers)) for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) h.append(key,item);
        resolve(new Response(Buffer.concat(chunks).length ? Buffer.concat(chunks) : null, { status:res.statusCode, headers:h }));
      });
    });
    req.on('error', reject); req.end(body);
  });
  const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  try {
    const start = await call('/auth/yandex/real-start');
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get('location'));
    assert.equal(location.searchParams.get('scope'), 'login:info');
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
    const state = location.searchParams.get('state'), stateCookie = cookies(start);
    const bad = await call('/auth/yandex/callback?code=x&state=wrong', { cookie:stateCookie });
    assert.match(bad.headers.get('location'), /auth_error/);
    const callback = await call('/auth/yandex/callback?code=x&state=' + state, {
      cookie:stateCookie, headers:{ 'sec-fetch-site':'cross-site', 'sec-fetch-mode':'navigate', 'sec-fetch-dest':'document' },
    });
    assert.equal(callback.status, 303, 'callback status ' + callback.status);
    assert.equal(callback.headers.get('location'), '/');
    const all = cookies(callback);
    const preview = all.split('; ').find(x => x.startsWith('volna_preview='));
    assert.ok(preview);
    assert.equal((await call('/preview/link', { cookie:all })).status, 403);
    const admin = await call('/preview/login', { method:'POST', body:'account=admin' });
    assert.equal(admin.status, 303);
    const adminCookie = cookies(admin);
    const post = (path, cookie, body, method = 'POST') => call(path, { method, cookie,
      body:JSON.stringify(body), headers:{ 'content-type':'application/json' } });
    assert.equal((await post('/api/v1/profile-requests/email-verification', all, { action:'send' })).status, 202);
    const mail = await (await call('/preview/mail', { cookie:all })).text();
    const code = /\d{6}/.exec(mail)?.[0]; assert.ok(code);
    assert.equal((await post('/api/v1/profile-requests/email-verification', all, { action:'verify', code })).status, 200);
    const form = { school_id:'synthetic-school', first_name:'Тестовый', last_name:'Участник', class_name:'8А' };
    const submission = await post('/api/v1/profile-requests', all, form);
    assert.equal(submission.status, 202);
    const { request_id } = await submission.json();
    assert.equal((await post('/api/v1/profile-requests/' + request_id, adminCookie, { decision:'approve' }, 'PATCH')).status, 200);
    const profile = await (await call('/api/v1/me', { cookie:all })).json();
    assert.equal(profile.profile.role, 'student');
    const page = await (await call('/auth/yandex/start', { cookie:adminCookie })).text();
    assert.doesNotMatch(page, /value="new-[a-f0-9]{32}"/);
    const again = await call('/auth/yandex/real-start');
    const next = new URL(again.headers.get('location'));
    const returned = await call('/auth/yandex/callback?code=y&state=' + next.searchParams.get('state'), { cookie:cookies(again) });
    assert.equal((await (await call('/api/v1/me', { cookie:cookies(returned) })).json()).profile.id, profile.profile.id);
    // A real-backed preview session cannot access an endpoint without its OAuth cookie.
    assert.equal((await call('/preview/step-up-mail', { cookie:preview })).status, 404);
    const logout = await call('/auth/yandex/logout', { method:'POST', cookie:all });
    assert.equal(logout.status, 200);
    assert.equal((await call('/preview/link', { cookie:all })).status, 200);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
