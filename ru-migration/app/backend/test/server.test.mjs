import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, resolveListenConfiguration } from '../server.mjs';

test('container listens on the platform port unless explicitly overridden', () => {
  assert.deepEqual(resolveListenConfiguration({}), { host: '127.0.0.1', port: 4178 });
  assert.deepEqual(resolveListenConfiguration({ PORT: '9090', FAM_RU_HOST: '0.0.0.0' }), { host: '0.0.0.0', port: 9090 });
  assert.equal(resolveListenConfiguration({ PORT: '9090', FAM_RU_PORT: '4178' }).port, 4178);
  for (const port of ['0', '65536', '8080junk', '-1', '3.5']) assert.throws(() => resolveListenConfiguration({ PORT: port }));
});

async function withServer(handler, run) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  try { await run(`http://127.0.0.1:${port}`); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('stable script and style URLs revalidate without downloading unchanged files', async () => {
  await withServer({}, async origin => {
    for (const path of ['/navigation.js', '/shell.css', '/sw.js', '/manifest.webmanifest']) {
      const first = await fetch(origin + path);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('cache-control'), 'no-cache');
      const etag = first.headers.get('etag');
      assert.match(etag, /^"[a-f0-9]{64}"$/);
      const unchanged = await fetch(origin + path, { headers: { 'if-none-match': `W/${etag}` } });
      assert.equal(unchanged.status, 304);
      assert.equal(await unchanged.text(), '');
      const changed = await fetch(origin + path, { headers: { 'if-none-match': '"old-release"' } });
      assert.equal(changed.status, 200);
      assert.equal(changed.headers.get('etag'), etag);
    }
    assert.equal((await fetch(origin)).headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(origin + '/api/v1/status', { headers: { 'if-none-match': '*' } })).headers.get('cache-control'), 'no-store');
  });
});

test('legacy source config and CSP are exposed only for an explicitly configured link',async()=>{
  await withServer({},async origin=>{
    assert.equal((await fetch(origin+'/api/v1/account-link/config')).status,404);
    assert.doesNotMatch((await fetch(origin)).headers.get('content-security-policy'),/supabase/);
  });
  const config={issuer:'https://synthetic.supabase.co/auth/v1',publicKey:'sb_publishable_synthetic'};
  await withServer({legacyLinkConfig:config},async origin=>{
    assert.deepEqual(await (await fetch(origin+'/api/v1/account-link/config')).json(),{ok:true,...config});
    assert.match((await fetch(origin)).headers.get('content-security-policy'),/connect-src 'self' https:\/\/synthetic\.supabase\.co/);
  });
});

test('legacy identity configuration rejects noncanonical or untrusted origins at startup', () => {
  for (const issuer of ['http://synthetic.supabase.co/auth/v1',
    'https://synthetic.supabase.co.evil.example/auth/v1',
    'https://synthetic.supabase.co:8443/auth/v1',
    'https://user@synthetic.supabase.co/auth/v1',
    'https://synthetic.supabase.co/auth/v1?redirect=other',
    'https://synthetic.supabase.co/auth/v1#fragment',
    'https://synthetic.supabase.co/other', 'invalid', undefined]) {
    assert.throws(() => createServer({ legacyLinkConfig: { issuer } }), /invalid_legacy_identity_origin/);
  }
});

test('isolated server serves the local FAM RU shell and its price formatter without remote SDKs', async () => {
  await withServer({}, async origin => {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.equal(page.headers.get('strict-transport-security'), 'max-age=31536000');
    const html = await page.text();
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'(?:;|$)/);
    assert.doesNotMatch(page.headers.get('content-security-policy'), /script-src[^;]*unsafe-inline/);
    assert.match(page.headers.get('content-security-policy'), /style-src 'self'(?:;|$)/);
    assert.doesNotMatch(page.headers.get('content-security-policy'), /style-src[^;]*unsafe-inline/);
    assert.match(page.headers.get('content-security-policy'), /img-src 'self' data: blob:;/);
    assert.match(html, /<script src="\/shell-bootstrap\.js"><\/script>/);
    assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
    const manifestResponse = await fetch(new URL('/manifest.webmanifest', origin));
    assert.match(manifestResponse.headers.get('content-type'), /application\/manifest\+json/);
    const manifest = await manifestResponse.json();
    assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) {
      const response = await fetch(new URL(icon.src, origin));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'image/png');
    }
    const worker = await fetch(new URL('/sw.js', origin));
    assert.match(worker.headers.get('content-type'), /javascript/);
    assert.equal(worker.headers.get('cache-control'), 'no-cache');
    assert.equal((await fetch(new URL('/offline.html', origin))).status, 200);
    for (const module of [
      'public-board.js', 'messages.js', 'notifications.js', 'listing-submit.js', 'category-hints.js',
      'description-helper.js', 'listing-moderation.js', 'avatar-workflow.js',
      'profile-settings.js', 'account-workflow.js', 'idea-history.js',
      'own-listings.js', 'hero-carousel.js', 'navigation.js', 'pulse.js',
    ]) assert.match(html, new RegExp(`<script type="module" src="/${module}"><\\/script>`));
    assert.doesNotMatch(html, /<script\s*>[\s\S]*?<\/script>/i);
    assert.match(html, /<link rel="stylesheet" href="\/shell\.css">/);
    assert.match(html, /<link rel="stylesheet" href="\/public-board\.css">/);
    assert.doesNotMatch(html, /<style\b/i);
    assert.doesNotMatch(html, /\sstyle\s*=/i);
    assert.match(html, /src="\/price-format\.js"/);
    assert.doesNotMatch(html, /https:\/\/[^"']+\.supabase\.co/);

    const shellStyles = await fetch(new URL('/shell.css', origin));
    assert.equal(shellStyles.status, 200);
    assert.match(shellStyles.headers.get('content-type'), /text\/css/);
    assert.match(await shellStyles.text(), /--bg: #0F1014/);

    const bootstrap = await fetch(new URL('/shell-bootstrap.js', origin));
    assert.equal(bootstrap.status, 200);
    assert.match(bootstrap.headers.get('content-type'), /javascript/);
    const bootstrapSource = await bootstrap.text();
    assert.match(bootstrapSource, /document\.body\.innerHTML/);
    assert.match(bootstrapSource, /ruListingForm/);
    assert.match(bootstrapSource, /id="ruOpenMessages"/);
    assert.match(bootstrapSource, /id="ruMessages"/);
    assert.doesNotMatch(bootstrapSource, /createElement\(['"]script['"]\)/);
    assert.match(bootstrapSource, /auth\/yandex\/start/);
    assert.match(bootstrapSource, /class="logo-title">Волна</);
    for (const [asset, type] of [['volna-mark.svg', 'image/svg+xml'], ['volna-permanent.webp', 'image/webp'],
      ['volna-banner-01.jpg', 'image/jpeg']]) {
      const response = await fetch(new URL(`/assets/${asset}`, origin));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), type);
    }
    assert.match(bootstrapSource, /id="ruPulse"/);
    assert.match(bootstrapSource, /fetch\("\/api\/v1\/site-errors"/);
    assert.match(bootstrapSource, /JSON\.stringify\(\{ event_code: eventCode, page_area: pageArea \}\)/);
    assert.doesNotMatch(bootstrapSource, /body:\s*JSON\.stringify\(\{[^}]*\b(?:error|message|user_id):/);

    const formatter = await fetch(new URL('/price-format.js', origin));
    assert.equal(formatter.status, 200);
    assert.match(formatter.headers.get('content-type'), /javascript/);
    assert.match(await formatter.text(), /formatListingPrice/);

    const publicBoard = await fetch(new URL('/public-board.js', origin));
    assert.equal(publicBoard.status, 200);
    assert.match(publicBoard.headers.get('content-type'), /javascript/);
    assert.match(await publicBoard.text(), /api\/v1\/listings/);

    const listingSubmit = await fetch(new URL('/listing-submit.js', origin));
    assert.equal(listingSubmit.status, 200);
    assert.match(listingSubmit.headers.get('content-type'), /javascript/);
    assert.match(await listingSubmit.text(), /api\/v1\/media\/pending/);

    const messages = await fetch(new URL('/messages.js', origin));
    assert.equal(messages.status, 200);
    assert.match(messages.headers.get('content-type'), /javascript/);
    assert.match(await messages.text(), /api\/v1\/messages/);

    const pulse = await fetch(new URL('/pulse.js', origin));
    assert.equal(pulse.status, 200);
    assert.match(await pulse.text(), /api\/v1\/pulse/);
    assert.doesNotMatch(bootstrapSource, /createElement\(['"]script['"]\)/);
    assert.doesNotMatch(bootstrapSource, /selfDeletePassword/);

    const moderation = await fetch(new URL('/listing-moderation.js', origin));
    assert.equal(moderation.status, 200);
    assert.match(moderation.headers.get('content-type'), /javascript/);
    const moderationSource = await moderation.text();
    assert.match(moderationSource, /api\/v1\/listings\/moderation/);
    assert.doesNotMatch(moderationSource, /link\.href = '\/auth\/yandex\/start\?reauth=1'/);
    assert.match(moderationSource, /step-up-email\.js/);
    assert.match(moderationSource, /api\/v1\/school\/admin\/overview/);
    assert.match(moderationSource, /api\/v1\/school\/admin\/safety-reports/);
    assert.match(moderationSource, /УДАЛИТЬ АККАУНТ УЧАСТНИКА/);

    const account = await fetch(new URL('/account-workflow.js', origin));
    assert.equal(account.status, 200);
    assert.match(await account.text(), /url: '\/api\/v1\/me\/account'/);

    const boardStyles = await fetch(new URL('/public-board.css', origin));
    assert.equal(boardStyles.status, 200);
    assert.match(boardStyles.headers.get('content-type'), /text\/css/);
  });
});

test('unconfigured isolated server fails closed for health and user API routes', async () => {
  await withServer({}, async origin => {
    const health = await fetch(new URL('/api/health', origin));
    assert.equal(health.status, 503);
    assert.equal((await health.json()).mode, 'isolated-copy');

    const api = await fetch(new URL('/api/v1/listings', origin));
    assert.equal(api.status, 503);
    assert.equal((await api.json()).error, 'backend_not_configured');

    const pulse = await fetch(new URL('/api/v1/pulse', origin));
    assert.equal(pulse.status, 503);
    assert.equal((await pulse.json()).error, 'backend_not_configured');

    const overview = await fetch(new URL('/api/v1/school/admin/overview', origin));
    assert.equal(overview.status, 503);
    assert.equal((await overview.json()).error, 'backend_not_configured');

    const safety = await fetch(new URL('/api/v1/school/admin/safety-reports', origin));
    assert.equal(safety.status, 503);
    assert.equal((await safety.json()).error, 'backend_not_configured');
  });
});

test('step-up route is routed through the backend and preserves the HttpOnly Set-Cookie header', async () => {
  await withServer({ listingsApi: async req => {
    assert.equal(new URL(req.url, 'http://localhost').pathname, '/api/v1/me/step-up/email');
    return { status: 200, body: { ok: true }, headers: { 'set-cookie': 'fam_ru_step_up=synthetic; Path=/; HttpOnly' } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/me/step-up/email', origin), { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'verify', code: '123456' }) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
});

test('server routes the internal coder bridge separately from public user APIs', async () => {
  let calls = 0;
  await withServer({ coderTaskBridge: async req => {
    calls++;
    assert.equal(req.method, 'POST');
    return { status: 200, body: { ok: true, task: null, diagnostic_id: '123e4567-e89b-42d3-a456-426614174000' },
      headers: { 'x-fam-diagnostic-id': '123e4567-e89b-42d3-a456-426614174000' } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/internal/coder-task', origin), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'claim', target_branch: 'codex/fam-ru-synthetic-test',
        target_revision: 'a'.repeat(40) }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-fam-diagnostic-id'), '123e4567-e89b-42d3-a456-426614174000');
    assert.deepEqual(await response.json(), { ok: true, task: null, diagnostic_id: '123e4567-e89b-42d3-a456-426614174000' });
    assert.equal(calls, 1);
  });
});


test('public HTTP allowlist never exposes private YDB table routes', async () => {
  let publicApiCalls = 0;
  await withServer({
    listingsApi: async () => { publicApiCalls++; return { status: 200, body: { ok: true } }; },
  }, async origin => {
    const privatePaths = [
      '/api/v1/fam-agent-ideas',
      '/api/v1/fam-agent-tasks',
      '/api/v1/fam-agent-task-events',
      '/api/v1/events',
      '/api/v1/school-accounts',
      '/api/v1/message-limits',
      '/api/v1/content-rate-limits',
      '/api/v1/submission-quotas',
    ];
    for (const path of privatePaths) {
      for (const method of ['GET', 'POST']) {
        const response = await fetch(new URL(path, origin), { method });
        assert.equal(response.status, 404, `${method} ${path}`);
      }
    }
    assert.equal(publicApiCalls, 0, 'private queue requests never reach the generic user API');
  });
});

test('configured server reports full readiness only when object storage is configured', async () => {
  const state = {
    mode: 'isolated-copy', ready: true,
    services: { auth: true, database: true, objectStorage: true },
    message: 'Russian backend, database, and object storage are configured.',
  };
  await withServer({ getReadiness: () => state }, async origin => {
    for (const path of ['/api/health', '/api/v1/status']) {
      const response = await fetch(new URL(path, origin));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('x-frame-options'), 'DENY');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
      assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
      assert.deepEqual(await response.json(), state);
    }
  });
});

test('health endpoint fails closed when runtime readiness is malformed or unavailable', async () => {
  await withServer({ getReadiness: async () => { throw new Error('synthetic unavailable'); } }, async origin => {
    const response = await fetch(new URL('/api/health', origin));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).ready, false);
  });
  await withServer({ getReadiness: () => ({ ready: 'yes' }) }, async origin => {
    const response = await fetch(new URL('/api/health', origin));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).ready, false);
  });
});

test('isolated server dispatches private idea-image reads through the media API', async () => {
  const paths = [];
  const listingPaths = [];
  await withServer({
    mediaApi: async request => { paths.push(request.url); return { status: 200, body: Buffer.from('synthetic'), headers: { 'content-type': 'image/webp' } }; },
    listingsApi: async request => { listingPaths.push(`${request.method} ${request.url}`); return { status: 200, body: { ok: true } }; },
  }, async origin => {
    const response = await fetch(new URL('/api/v1/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/images/2', origin));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/webp');
    assert.equal(await response.text(), 'synthetic');
    const upload = await fetch(new URL('/api/v1/ideas/media/pending', origin), { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'synthetic' });
    assert.equal(upload.status, 200);
    assert.deepEqual(paths, ['/api/v1/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/images/2', '/api/v1/ideas/media/pending']);
    assert.equal((await fetch(new URL('/api/v1/school/ideas', origin))).status, 200);
    assert.equal((await fetch(new URL('/api/v1/school/ideas/workflow', origin))).status, 200);
    assert.equal((await fetch(new URL('/api/v1/school/ideas/workflow/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/status', origin), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'in_progress' }),
    })).status, 200);
    assert.equal((await fetch(new URL('/api/v1/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', origin), { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(new URL('/api/v1/school/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/images', origin), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
    })).status, 200);
    assert.equal((await fetch(new URL('/api/v1/school/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/moderation', origin), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
    })).status, 200);
    assert.deepEqual(listingPaths, ['GET /api/v1/school/ideas', 'GET /api/v1/school/ideas/workflow',
      'PATCH /api/v1/school/ideas/workflow/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/status',
      'DELETE /api/v1/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'PATCH /api/v1/school/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/images', 'PATCH /api/v1/school/ideas/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/moderation']);
  });
});

test('self account deletion routes through the configured Russian backend', async () => {
  let method;
  await withServer({ listingsApi: async req => {
    method = req.method;
    return { status: 200, body: { ok: true, deleted: true } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/me/account', origin), {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'synthetic' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, deleted: true });
    assert.equal(method, 'DELETE');
  });
});

test('school safety reports route through the configured Russian backend', async () => {
  let routed;
  await withServer({ listingsApi: async request => {
    routed = { method: request.method, url: request.url };
    return { status: 200, body: { ok: true, reports: [] } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/school/admin/safety-reports', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(routed, { method: 'GET', url: '/api/v1/school/admin/safety-reports' });
  });
});

test('school admin overview routes through the configured Russian backend', async () => {
  let routed;
  await withServer({ listingsApi: async request => {
    routed = { method: request.method, url: request.url };
    return { status: 200, body: { ok: true, users: [] } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/school/admin/overview', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(routed, { method: 'GET', url: '/api/v1/school/admin/overview' });
  });
});

test('direct school account deletion routes through the configured Russian backend', async () => {
  let url;
  const targetId = '22222222-2222-4222-8222-222222222222';
  await withServer({ listingsApi: async req => {
    url = req.url;
    return { status: 200, body: { ok: true, deleted: true } };
  } }, async origin => {
    const response = await fetch(new URL(`/api/v1/school/accounts/${targetId}`, origin), {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'synthetic' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, deleted: true });
    assert.equal(url, `/api/v1/school/accounts/${targetId}`);
  });
});

test('isolated server returns Yandex OAuth redirects without proxying credentials through the browser', async () => {
  await withServer({ authApi: async request => ({
    status: 302,
    headers: { location: 'https://oauth.yandex.ru/authorize?response_type=code&state=synthetic', 'set-cookie': 'fam_ru_oauth_state=synthetic; HttpOnly; SameSite=Lax' },
    body: null,
  }) }, async origin => {
    const response = await fetch(new URL('/auth/yandex/start', origin), { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.match(response.headers.get('location'), /^https:\/\/oauth\.yandex\.ru\/authorize/);
    assert.match(response.headers.get('set-cookie'), /HttpOnly/);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  });
  await withServer({}, async origin => {
    const response = await fetch(new URL('/auth/yandex/start', origin));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: 'auth_not_configured' });
  });
});

test('isolated server routes favorite API requests to the authenticated backend', async () => {
  const routed = [];
  await withServer({ listingsApi: async request => {
    routed.push({ method: request.method, url: request.url });
    return { status: 200, body: { ok: true, favorited: request.method === 'PUT' } };
  } }, async origin => {
    const id = '11111111-1111-4111-8111-111111111111';
    const put = await fetch(new URL(`/api/v1/listings/${id}/favorite`, origin), { method: 'PUT' });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), { ok: true, favorited: true });
    const list = await fetch(new URL('/api/v1/favorites', origin));
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { ok: true, favorited: false });
    const idea = await fetch(new URL('/api/v1/ideas', origin), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'synthetic' }) });
    assert.equal(idea.status, 200);
    assert.deepEqual(await idea.json(), { ok: true, favorited: false });
    const message = await fetch(new URL('/api/v1/messages', origin), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'synthetic' }) });
    assert.equal(message.status, 200);
    assert.deepEqual(await message.json(), { ok: true, favorited: false });
    const inbox = await fetch(new URL('/api/v1/messages', origin));
    assert.equal(inbox.status, 200);
    assert.deepEqual(await inbox.json(), { ok: true, favorited: false });
    const profileStatus = await fetch(new URL('/api/v1/profile-requests', origin));
    assert.equal(profileStatus.status, 200);
    assert.deepEqual(await profileStatus.json(), { ok: true, favorited: false });
  });
  assert.deepEqual(routed, [
    { method: 'PUT', url: `/api/v1/listings/11111111-1111-4111-8111-111111111111/favorite` },
    { method: 'GET', url: '/api/v1/favorites' },
    { method: 'POST', url: '/api/v1/ideas' },
    { method: 'POST', url: '/api/v1/messages' },
    { method: 'GET', url: '/api/v1/messages' },
    { method: 'GET', url: '/api/v1/profile-requests' },
  ]);
});

test('isolated server routes school suspension status to listings API', async () => {
  let routed = false;
  await withServer({ listingsApi: async request => {
    if (request.method === 'GET' && new URL(request.url, 'http://localhost').pathname === '/api/v1/suspensions') routed = true;
    return { status: 200, body: { ok: true, suspensions: [] } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/suspensions', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, suspensions: [] });
  });
  assert.equal(routed, true);
});

test('isolated server dispatches role-management target listing and revocation to listings API', async () => {
  const routed = [];
  await withServer({ listingsApi: async request => {
    routed.push(`${request.method} ${new URL(request.url, 'http://localhost').pathname}`);
    return { status: 200, body: { ok: true } };
  } }, async origin => {
    const targets = await fetch(new URL('/api/v1/role-management/targets', origin));
    assert.equal(targets.status, 200);
    const revoke = await fetch(new URL('/api/v1/role-management/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', origin), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'revoke' }),
    });
    assert.equal(revoke.status, 200);
  });
  assert.deepEqual(routed, [
    'GET /api/v1/role-management/targets',
    'PATCH /api/v1/role-management/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  ]);
});

test('isolated server dispatches the authenticated own-ideas history route to listings API', async () => {
  let routed = false;
  await withServer({ listingsApi: async request => {
    routed = request.method === 'GET' && new URL(request.url, 'http://localhost').pathname === '/api/v1/me/ideas';
    return { status: 200, body: { ok: true, ideas: [] } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/me/ideas', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, ideas: [] });
  });
  assert.equal(routed, true);
});

test('isolated server routes personal suspension status to the authenticated listings API', async () => {
  await withServer({ listingsApi: async request => ({ status: 200, body: {
    ok: true, route: new URL(request.url, 'http://localhost').pathname,
  } }) }, async origin => {
    const response = await fetch(new URL('/api/v1/me/suspension', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, route: '/api/v1/me/suspension' });
  });
});

test('isolated server routes private image uploads only to the configured media handler', async () => {
  await withServer({ mediaApi: async request => ({ status: 201, body: { ok: true, method: request.method, type: request.headers['content-type'] } }) }, async origin => {
    const response = await fetch(new URL('/api/v1/media/pending', origin), { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'synthetic-image' });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true, method: 'POST', type: 'image/png' });
  });
  await withServer({}, async origin => {
    const response = await fetch(new URL('/api/v1/media/pending', origin), { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'synthetic-image' });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, error: 'media_unavailable' });
  });
  const paths = [];
  await withServer({ mediaApi: async request => { paths.push(`${request.method} ${request.url}`); return { status: 201, body: { ok: true } }; } }, async origin => {
    const response = await fetch(new URL('/api/v1/avatars/media/pending', origin), { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'synthetic-image' });
    assert.equal(response.status, 201);
    assert.deepEqual(paths, ['POST /api/v1/avatars/media/pending']);
  });
});

test('isolated server sends photo bytes with verified image headers instead of JSON serialization', async () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await withServer({ mediaApi: async () => ({ status: 200, body: Buffer.from([0x52, 0x49, 0x46, 0x46]),
    headers: { 'content-type': 'image/webp', 'cache-control': 'private, no-store' } }) }, async origin => {
    const response = await fetch(new URL(`/api/v1/listings/${id}/photo`, origin));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/webp');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0x52, 0x49, 0x46, 0x46]);
  });
});

test('isolated server routes school listing moderation to the backend', async () => {
  await withServer({ listingsApi: async request => ({ status: 200, body: { ok: true, method: request.method } }) }, async origin => {
    const id = '11111111-1111-4111-8111-111111111111';
    const response = await fetch(new URL(`/api/v1/listings/${id}/moderation`, origin), {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, method: 'PATCH' });
  });
});

test('isolated server routes the owner-only event image archive API to the media backend', async () => {
  const paths = [];
  await withServer({ mediaApi: async request => {
    paths.push(`${request.method} ${request.url}`);
    return { status: 200, body: { ok: true, images: [] } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/me/archived-event-images', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, images: [] });
    assert.deepEqual(paths, ['GET /api/v1/me/archived-event-images']);
  });
});

test('isolated server routes school administrator listing deletion to the backend', async () => {
  let received;
  await withServer({ listingsApi: async request => {
    received = { method: request.method, url: request.url };
    return { status: 200, body: { ok: true } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/school/listings/11111111-1111-4111-8111-111111111111', origin), {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmation: 'УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ' }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(received, { method: 'DELETE', url: '/api/v1/school/listings/11111111-1111-4111-8111-111111111111' });
  });
});

test('isolated server routes listing contact messages to the configured backend', async () => {
  let received;
  await withServer({ listingsApi: async request => { received = { method: request.method, url: request.url, body: await new Promise(resolve => {
    let value = ''; request.setEncoding('utf8'); request.on('data', chunk => { value += chunk; }); request.on('end', () => resolve(value));
  }) }; return { status: 201, body: { ok: true } }; } }, async origin => {
    const response = await fetch(new URL('/api/v1/listings/11111111-1111-4111-8111-111111111111/contact', origin), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'hello' }),
    });
    assert.equal(response.status, 201);
    assert.deepEqual(received, { method: 'POST', url: '/api/v1/listings/11111111-1111-4111-8111-111111111111/contact', body: '{"body":"hello"}' });
  });
});

test('isolated server routes the private moderation queue to the listings API', async () => {
  await withServer({ listingsApi: async request => ({ status: 200, body: { ok: true, route: request.url } }) }, async origin => {
    const response = await fetch(new URL('/api/v1/listings/moderation', origin));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, route: '/api/v1/listings/moderation' });
  });
});

test('isolated server routes the event registration API only to its configured backend', async () => {
  const routed = [];
  const id = '11111111-1111-4111-8111-111111111111';
  await withServer({ listingsApi: async request => {
    routed.push(`${request.method} ${request.url}`);
    return { status: 200, body: { ok: true, method: request.method } };
  } }, async origin => {
    for (const [method, pathname] of [
      ['GET', `/api/v1/listings/${id}/occupancy`],
      ['GET', '/api/v1/event-registrations'],
      ['POST', `/api/v1/listings/${id}/registrations`],
      ['GET', `/api/v1/listings/${id}/registrations`],
      ['DELETE', `/api/v1/listings/${id}/registrations/me`],
      ['PATCH', `/api/v1/listings/${id}/registrations/22222222-2222-4222-8222-222222222222`],
    ]) {
      const response = await fetch(new URL(pathname, origin), { method, headers: { 'content-type': 'application/json' }, body: ['POST', 'PATCH'].includes(method) ? '{}' : undefined });
      assert.equal(response.status, 200, `${method} ${pathname}: ${await response.clone().text()}`);
      assert.deepEqual(await response.json(), { ok: true, method });
    }
  });
  assert.deepEqual(routed, [
    'GET /api/v1/listings/11111111-1111-4111-8111-111111111111/occupancy',
    'GET /api/v1/event-registrations',
    'POST /api/v1/listings/11111111-1111-4111-8111-111111111111/registrations',
    'GET /api/v1/listings/11111111-1111-4111-8111-111111111111/registrations',
    'DELETE /api/v1/listings/11111111-1111-4111-8111-111111111111/registrations/me',
    'PATCH /api/v1/listings/11111111-1111-4111-8111-111111111111/registrations/22222222-2222-4222-8222-222222222222',
  ]);
  await withServer({}, async origin => {
    const response = await fetch(new URL(`/api/v1/listings/${id}/registrations`, origin), { method: 'POST', body: '{}' });
    assert.equal(response.status, 503);
  });
});

test('event registration routes reject malformed identifiers before invoking the backend', async () => {
  let calls = 0;
  await withServer({ listingsApi: async () => { calls++; return { status: 200, body: {} }; } }, async origin => {
    const valid = '11111111-1111-4111-8111-111111111111';
    for (const [method, pathname] of [
      ['GET', '/api/v1/listings/not-a-uuid/registrations'],
      ['GET', '/api/v1/listings/11111111-1111-4111-7111-111111111111/registrations'],
      ['PATCH', `/api/v1/listings/${valid}/registrations/------------------------------------`],
      ['PATCH', `/api/v1/listings/${valid}/registrations/22222222-2222-4222-7222-222222222222`],
    ]) {
      const response = await fetch(new URL(pathname, origin), { method });
      assert.equal(response.status, 404, pathname);
    }
  });
  assert.equal(calls, 0);
});

test('isolated server routes school catalog and access-request lifecycle to the configured backend', async () => {
  const routed = [];
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  await withServer({ listingsApi: async request => {
    routed.push(`${request.method} ${request.url}`);
    return { status: 200, body: { ok: true, route: request.url } };
  } }, async origin => {
    for (const [method, pathname] of [
      ['GET', '/api/v1/schools'],
      ['PATCH', '/api/v1/me'],
      ['POST', '/api/v1/profile-requests'],
      ['POST', '/api/v1/profile-requests/email-verification'],
      ['GET', '/api/v1/profile-requests/review'],
      ['GET', '/api/v1/staff-verifications'],
      ['PATCH', `/api/v1/staff-verifications/${id}`],
      ['PATCH', `/api/v1/profile-requests/${id}`],
      ['POST', '/api/v1/role-requests'],
      ['POST', '/api/v1/role-requests/email-verification'],
      ['GET', '/api/v1/role-requests'],
      ['GET', '/api/v1/role-requests/review'],
      ['PATCH', `/api/v1/role-requests/${id}`],
      ['GET', '/api/v1/messages/moderation'],
      ['PATCH', `/api/v1/messages/moderation/${id}`],
      ['GET', '/api/v1/deletion-requests/targets'],
      ['GET', '/api/v1/deletion-requests'],
      ['GET', '/api/v1/deletion-requests/review'],
      ['POST', '/api/v1/deletion-requests'],
      ['PATCH', `/api/v1/deletion-requests/${id}`],
      ['DELETE', `/api/v1/school/accounts/${id}`],
    ]) {
      const response = await fetch(new URL(pathname, origin), { method, headers: { 'content-type': 'application/json' }, body: ['POST', 'PATCH'].includes(method) ? '{}' : undefined });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, route: pathname });
    }
  });
  assert.deepEqual(routed, [
    'GET /api/v1/schools', 'PATCH /api/v1/me', 'POST /api/v1/profile-requests', 'POST /api/v1/profile-requests/email-verification', 'GET /api/v1/profile-requests/review', 'GET /api/v1/staff-verifications', `PATCH /api/v1/staff-verifications/${id}`, `PATCH /api/v1/profile-requests/${id}`,
    'POST /api/v1/role-requests', 'POST /api/v1/role-requests/email-verification', 'GET /api/v1/role-requests', 'GET /api/v1/role-requests/review', `PATCH /api/v1/role-requests/${id}`,
    'GET /api/v1/messages/moderation', `PATCH /api/v1/messages/moderation/${id}`,
    'GET /api/v1/deletion-requests/targets', 'GET /api/v1/deletion-requests', 'GET /api/v1/deletion-requests/review', 'POST /api/v1/deletion-requests', `PATCH /api/v1/deletion-requests/${id}`, `DELETE /api/v1/school/accounts/${id}`,
  ]);
});

test('isolated server routes anonymous site error counters only to its configured backend', async () => {
  let routed;
  await withServer({ listingsApi: async request => {
    routed = `${request.method} ${request.url}`;
    return { status: 202, body: { ok: true } };
  } }, async origin => {
    const response = await fetch(new URL('/api/v1/site-errors', origin), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_code: 'js_runtime', page_area: 'other' }),
    });
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(routed, 'POST /api/v1/site-errors');
  });
  await withServer({}, async origin => {
    const response = await fetch(new URL('/api/v1/site-errors', origin), { method: 'POST', body: '{}' });
    assert.equal(response.status, 503);
  });
});

test('isolated server does not expose global technical alerts through a school-admin route', async () => {
  await withServer({ listingsApi: async request => ({ status: 200, body: { ok: true, route: request.url } }) }, async origin => {
    const response = await fetch(new URL('/api/v1/school/admin/technical-alerts', origin));
    assert.equal(response.status, 404);
  });
});

test('own listing lookup reaches the HTTP handler only for POST', async () => {
  const calls = [];
  await withServer({ listingsApi: async req => {
    calls.push([req.method, req.url]);
    return { status: 200, body: { ok: true, listing_ids: [] } };
  } }, async origin => {
    const response = await fetch(origin + '/api/v1/me/listings/lookup', { method: 'POST', body: '{}' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, listing_ids: [] });
    assert.equal((await fetch(origin + '/api/v1/me/listings/lookup')).status, 404);
    assert.deepEqual(calls, [['POST', '/api/v1/me/listings/lookup']]);
  });
});

test('own listing status is routed only for a valid listing ID', async () => {
  const calls = [];
  await withServer({ listingsApi: async req => {
    calls.push(req.url); return { status: 200, body: { ok: true, owner_id: 'owner', exists: true } };
  } }, async origin => {
    const path = '/api/v1/me/listings/11111111-1111-4111-8111-111111111111';
    assert.deepEqual(await (await fetch(origin + path)).json(), { ok: true, owner_id: 'owner', exists: true });
    assert.equal((await fetch(origin + '/api/v1/me/listings/not-an-id')).status, 404);
    assert.deepEqual(calls, [path]);
  });
});

test('poll votes and event registration lists route only canonical UUIDs',async()=>{
  const calls=[];
  await withServer({listingsApi:async req=>{
    calls.push([req.method,req.url]);return {status:200,body:{ok:true}};
  }},async origin=>{
    const id='11111111-1111-4111-8111-111111111111';
    const votes='/api/v1/pulse/polls/'+id+'/votes';
    const registrations='/api/v1/listings/'+id+'/registrations';
    assert.equal((await fetch(origin+votes,{method:'POST'})).status,200);
    assert.equal((await fetch(origin+registrations)).status,200);
    assert.equal((await fetch(origin+votes.replace(id,'11111111-1111-4111-8111111111111'),{method:'POST'})).status,404);
    assert.equal((await fetch(origin+registrations.replace(id,'11111111-1111-4111-8111111111111'))).status,404);
    assert.equal((await fetch(origin+votes)).status,404);
    assert.deepEqual(calls,[['POST',votes],['GET',registrations]]);
  });
});
