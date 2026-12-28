// Explicitly isolated entry point. The normal application never imports this file.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createRequestHandler, SECURITY_HEADERS } from './server.mjs';
import { createStageSyntheticAuth, STAGE_ISSUER, STAGE_LABELS } from './auth/stage-synthetic-auth.mjs';

export function stagingConfiguration(env) {
  const fail = () => { throw new Error('INVALID_STAGING_CONFIGURATION'); };
  if (env.FAM_RU_STAGE_ONLY !== '1') fail();
  const syntheticLogin = env.FAM_RU_STAGE_SYNTHETIC_LOGIN || '0';
  if (!['0','1'].includes(syntheticLogin)) fail();
  if (syntheticLogin === '1' && (!/^[A-Za-z0-9_-]{43,128}$/.test(env.FAM_RU_STAGE_SYNTHETIC_SECRET || '')
      || [env.FAM_RU_STAGE_ACCESS_TOKEN, env.FAM_RU_STAGE_SESSION_SECRET, env.FAM_RU_STAGE_SAFETY_KEY]
        .includes(env.FAM_RU_STAGE_SYNTHETIC_SECRET))) fail();
  let origin, database;
  try {
    origin = new URL(env.FAM_RU_STAGE_ORIGIN);
    database = new URL(env.FAM_RU_STAGE_DATABASE_URL);
  } catch { fail(); }
  if (origin.protocol !== 'https:' || origin.origin !== env.FAM_RU_STAGE_ORIGIN
      || origin.username || origin.password || origin.port || !origin.hostname.includes('.')
      || database.protocol !== 'grpcs:' || database.hostname !== 'ydb.serverless.yandexcloud.net'
      || database.port !== '2135' || database.pathname !== '/' || database.username || database.password
      || database.hash || [...database.searchParams.keys()].join(',') !== 'database'
      || !/^\/ru-central1\/[a-z0-9]{20,50}\/[a-z0-9]{20,50}$/.test(database.searchParams.get('database') || '')
      || !/^[a-f0-9]{32}$/.test(env.FAM_RU_STAGE_MARKER || '')
      || env.FAM_RU_STAGE_BUCKET !== 'ru-stage-' + env.FAM_RU_STAGE_MARKER
      || !/^[a-f0-9]{32}$/.test(env.FAM_RU_STAGE_YANDEX_CLIENT_ID || '')
      || !/^[A-Za-z0-9_-]{43,128}$/.test(env.FAM_RU_STAGE_ACCESS_TOKEN || '')
      || !/^[A-Za-z0-9_-]{43,128}$/.test(env.FAM_RU_STAGE_SESSION_SECRET || '')
      || !/^[A-Za-z0-9_-]{43,128}$/.test(env.FAM_RU_STAGE_SAFETY_KEY || '')
      || new Set([env.FAM_RU_STAGE_ACCESS_TOKEN, env.FAM_RU_STAGE_SESSION_SECRET, env.FAM_RU_STAGE_SAFETY_KEY]).size !== 3
      || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(env.FAM_RU_STAGE_SENDER || '')) fail();
  // Only these settings reach the runtime. In particular no legacy source,
  // worker tokens, external moderation, OIDC or alternate storage endpoints.
  return {
    origin: origin.origin, accessToken: env.FAM_RU_STAGE_ACCESS_TOKEN, marker: env.FAM_RU_STAGE_MARKER,
    syntheticAuth: syntheticLogin === '1'
      ? createStageSyntheticAuth({ marker: env.FAM_RU_STAGE_MARKER, secret: env.FAM_RU_STAGE_SYNTHETIC_SECRET }) : null,
    runtimeEnv: {
      ...(syntheticLogin === '1' ? { FAM_RU_STAGE_ONLY: '1', FAM_RU_STAGE_SYNTHETIC_LOGIN: '1' } : {}),
      FAM_RU_DATABASE_URL: database.href,
      FAM_RU_YANDEX_CLIENT_ID: env.FAM_RU_STAGE_YANDEX_CLIENT_ID,
      FAM_RU_YANDEX_REDIRECT_URI: origin.origin + '/auth/yandex/callback',
      FAM_RU_SESSION_SECRET: env.FAM_RU_STAGE_SESSION_SECRET,
      FAM_RU_SAFETY_HMAC_KEY: env.FAM_RU_STAGE_SAFETY_KEY,
      FAM_RU_S3_ENDPOINT: 'https://storage.yandexcloud.net',
      FAM_RU_S3_REGION: 'ru-central1', FAM_RU_S3_BUCKET: env.FAM_RU_STAGE_BUCKET,
      FAM_RU_S3_YANDEX_METADATA: '1', FAM_RU_POSTBOX_YANDEX_METADATA: '1',
      FAM_RU_POSTBOX_FROM_EMAIL: env.FAM_RU_STAGE_SENDER,
    },
  };
}

// Require an independently provisioned synthetic school marker before starting
// the application. This detects a mismatched database; it cannot establish that
// every row or bucket object is synthetic.
export async function verifyStagingDatabase(config) {
  const { Driver } = await import('@ydbjs/core');
  const { query } = await import('@ydbjs/query');
  const { createYdbCredentials } = await import('./auth/ydb-credentials.mjs');
  const driver = new Driver(config.runtimeEnv.FAM_RU_DATABASE_URL, {
    credentialsProvider: createYdbCredentials(config.runtimeEnv),
  });
  try {
    await driver.ready(AbortSignal.timeout(12000));
    const sql = query(driver);
    await verifyStagingMarker(sql, config.marker);
    if (config.syntheticAuth) await verifyStageSyntheticProfiles(sql, config.marker);
  } finally { await driver.close(); }
}

export async function verifyStagingMarker(sql, marker) {
  if (!/^[a-f0-9]{32}$/.test(marker || '')) throw new Error('INVALID_STAGING_MARKER');
  const rows = await sql`SELECT id, name FROM fam_schools WHERE id = ${'synthetic-stage-' + marker};`;
  if (rows[0]?.length !== 1 || rows[0][0].name !== 'Синтетический стенд')
    throw new Error('STAGING_DATABASE_MARKER_MISMATCH');
}

export async function verifyStageSyntheticProfiles(sql, marker) {
  if (!/^[a-f0-9]{32}$/.test(marker || '')) throw new Error('INVALID_STAGING_MARKER');
  for (const label of STAGE_LABELS) {
    const rows = await sql`SELECT school_id, role, active FROM fam_user_profiles
      WHERE issuer = ${STAGE_ISSUER} AND subject = ${marker + ':' + label} LIMIT 2;`;
    const expectedRole = label === 'admin' ? 'school_admin' : label === 'council' ? 'council_member' : 'student';
    const row = rows[0]?.[0];
    if (rows[0]?.length !== 1 || row.school_id !== 'synthetic-stage-' + marker
        || row.role !== expectedRole || row.active !== true) throw new Error('STAGING_SYNTHETIC_PROFILE_MISMATCH');
  }
}

// Called behind the same HTTPS access gate as the application.
export function createStageLoginHandler({ syntheticAuth, authApi, application }) {
  if (!syntheticAuth) return application;
  const labels = { student:'Ученик', second:'Второй ученик', admin:'Администратор', council:'Совет' };
  const page = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    + '<title>Тестовые роли</title><h1>Синтетический стенд</h1><p>Выберите вымышленную роль на 15 минут.</p>'
    + STAGE_LABELS.map(label => '<form method="post" action="/staging/session"><button name="role" value="'
      + label + '">' + labels[label] + '</button></form>').join('')
    + '<p><a href="/auth/yandex/start">Войти через Яндекс ID</a></p><p><a href="/">На доску</a></p></html>';
  return async (req, res) => {
    const path = new URL(req.url, 'https://stage.invalid').pathname;
    const finish = (status, headers = {}, body = '') => { res.writeHead(status, { 'cache-control':'no-store', ...headers }); res.end(body); };
    if (req.method === 'GET' && path === '/staging') return finish(200, {
      'content-type':'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      ...SECURITY_HEADERS,
      'referrer-policy':'same-origin',
    }, page);
    if (req.method === 'POST' && path === '/staging/session') {
      if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] || '')) return finish(415);
      let body = '', size = 0;
      for await (const chunk of req) {
        size += chunk.length; if (size > 1024) return finish(413);
        body += chunk.toString('utf8');
      }
      const fields = new URLSearchParams(body);
      if ([...fields.keys()].join(',') !== 'role' || !STAGE_LABELS.includes(fields.get('role'))) return finish(400);
      // Revoke any existing real session before switching to a synthetic one.
      const logout = await authApi({ method:'POST', url:'/auth/yandex/logout', headers:req.headers });
      if (logout.status !== 204) return finish(503);
      return finish(303, { location:'/', 'set-cookie':[logout.headers['set-cookie'], syntheticAuth.issue(fields.get('role'))] });
    }
    if (syntheticAuth.authenticate(req)) {
      if (req.method === 'POST' && path === '/auth/yandex/logout')
        return finish(204, { 'set-cookie':syntheticAuth.clear() });
      if (req.method === 'GET' && path === '/auth/yandex/start')
        return finish(303, { location:req.url, 'set-cookie':syntheticAuth.clear() });
    }
    return application(req, res);
  };
}

export function createStagingServer({ origin, accessToken, handler }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || !/^[A-Za-z0-9_-]{43,128}$/.test(accessToken || '')
      || typeof handler !== 'function') throw new Error('INVALID_STAGING_GATE');
  const hash = value => createHash('sha256').update(value).digest();
  const expected = hash('demo:' + accessToken);
  return createServer(async (req, res) => {
    const end = status => { res.writeHead(status, { ...SECURITY_HEADERS, 'cache-control': 'no-store' }); res.end(); };
    try {
      if (req.headers.host !== url.host || !req.url?.startsWith('/') || req.url.startsWith('//')
          || /\\|%(?:2f|5c|25|2e)/i.test(req.url.split('?')[0])) return end(400);
      const path = new URL(req.url, origin);
      if (path.origin !== origin) return end(400);
      const auth = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(req.headers.authorization || '');
      const decoded = auth ? Buffer.from(auth[1], 'base64') : Buffer.alloc(0);
      if (!auth || decoded.toString('base64') !== auth[1] || !timingSafeEqual(hash(decoded), expected)) {
        res.writeHead(401, { ...SECURITY_HEADERS, 'www-authenticate': 'Basic realm="Synthetic staging"', 'cache-control': 'no-store' });
        return res.end();
      }
      if (!['GET','HEAD'].includes(req.method) && req.headers.origin !== origin) return end(403);
      const navigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate'
        && req.headers['sec-fetch-dest'] === 'document';
      // The callback redirects to / with 303. Chromium may preserve
      // cross-site metadata for the whole navigation chain.
      const oauthReturn = navigation && ['/auth/yandex/callback', '/'].includes(path.pathname);
      if (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site']) && !oauthReturn)
        return end(403);
      res.setHeader('cache-control', 'no-store');
      await handler(req, res);
    } catch { if (!res.headersSent) end(503); else res.end(); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let runtime;
  try {
    const config = stagingConfiguration(process.env);
    const port = Number(process.env.PORT || 8080);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error();
    await verifyStagingDatabase(config);
    runtime = await (await import('./runtime.mjs')).createRuntime(config.runtimeEnv, {
      stageAuthenticate: config.syntheticAuth?.authenticate || null,
    });
    if (!runtime || (await runtime.getReadiness()).ready !== true) throw new Error();
    const application = createRequestHandler({
      listingsApi: runtime.listingsApi, authApi: runtime.authApi, mediaApi: runtime.mediaApi,
      getReadiness: runtime.getReadiness,
    });
    const server = createStagingServer({ ...config, handler: createStageLoginHandler({
      syntheticAuth: config.syntheticAuth, authApi: runtime.authApi, application,
    }) });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', resolve);
    });
    console.log('Isolated staging listener started');
    const stop = () => server.close(async () => { await runtime.close(); process.exit(0); });
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
  } catch {
    await runtime?.close();
    console.error('STAGING_STARTUP_REFUSED'); process.exitCode = 1;
  }
}
