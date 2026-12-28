// Isolated, ephemeral preview. Does not read cloud credentials or connect to production.
import { createServer } from 'node:http';
import { randomBytes, randomInt, timingSafeEqual, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const sharp = createRequire(new URL('../../app/backend/package.json', import.meta.url))('sharp');
import { createRequestHandler } from '../../app/backend/server.mjs';
import { createListingsApi } from '../../app/backend/services/listings-api.mjs';
import { createMediaApi } from '../../app/backend/services/media-api.mjs';
import { createSuspensionWriteGuard } from '../../app/backend/auth/suspension-write-guard.mjs';
import { createPendingImageStore } from '../../app/backend/media/pending-images.mjs';
import { createPreviewRepository } from './repository.mjs';
import { createSyntheticLink } from './synthetic-link.mjs';
import { createPreviewStaff } from './staff.mjs';
import { createPreviewRecovery } from './recovery-demo.mjs';
import { addPreviewSuspensions } from './suspension-demo.mjs';
import { addPreviewRoles } from './role-demo.mjs';
import { createStepUpCookie } from '../../app/backend/auth/step-up-cookie.mjs';
import { isPrivateAccountMediaKey } from '../../app/backend/media/account-media-keys.mjs';
import { createPreviewRequestBudget } from './request-budget.mjs';
import { createPreviewYandexBridge } from './yandex-preview-bridge.mjs';

export function createSyntheticPreview({ origin, accessToken, trustedTlsProxy = false, seed = true, yandexConfig } = {}) {
  const publicUrl = new URL(origin);
  const local = ['127.0.0.1','localhost'].includes(publicUrl.hostname) && publicUrl.protocol === 'http:';
  if (publicUrl.origin !== origin || (!local && (publicUrl.protocol !== 'https:' || !trustedTlsProxy))
      || !/^[A-Za-z0-9_-]{43,128}$/.test(accessToken || '')) throw Error('invalid preview configuration');
  const digest = s => createHash('sha256').update(s).digest();
  const expected = digest('demo:' + accessToken);
  const repository = createPreviewRepository(), sessions = new Map(), objects = new Map(), newIdentities = new Set();
  const bridge = yandexConfig ? createPreviewYandexBridge({ ...yandexConfig, origin }) : null;
  const externalAccounts = new Map(), externalIds = new Set(), verifiedAccount = Symbol('verified-preview-yandex-account');
  const sessionId = req => /(?:^|;\s*)volna_preview=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  const authenticate = req => {
    const s = sessions.get(sessionId(req));
    const profile = s && repository.profiles.get(s.account);
    if (s?.sourceKey && req[verifiedAccount] !== s.sourceKey) return null;
    return s && s.expires > Date.now() && (profile?.active || (!profile && newIdentities.has(s.account)))
      ? { issuer: 'https://synthetic.invalid', subject: s.account } : null;
  };
  const finishDeletion = repository.finishAccountDeletion;
  repository.finishAccountDeletion = async input => {
    const result = await finishDeletion(input);
    if (result.ok) {
      newIdentities.delete(input.subject);
      for (const [id, session] of sessions) if (session.account === input.subject) sessions.delete(id);
      stepUpMail.delete(input.subject + '@example.invalid');
      roleMail.delete(input.subject + '@example.invalid');
    }
    return result;
  };
  const syntheticLink = createSyntheticLink({ origin, onLinked: id => {
    repository.profiles.set('legacy-linked', { id, school_id: 'synthetic-school', role: 'student', active: true,
      first_name: 'Тестовый', last_name: 'Архив', class_name: '8А' });
  } });
  addPreviewSuspensions(repository);
  addPreviewRoles(repository);
  const stepUpCookie = createStepUpCookie({ secret: randomBytes(32), secure: !local });
  const stepUpMail = new Map();
  const resolveActor = identity => repository.profiles.get(identity?.subject) || null;
  const staff = createPreviewStaff({ authenticate, resolveActor, repository });
  const recovery = createPreviewRecovery({ origin, sessionId, authenticate });
  sharp.concurrency(1);
  sharp.cache(false);
  let storedBytes = 0;
  const images = createPendingImageStore({ sharp, maxBytes: 2 * 1024 * 1024, maxPixels: 2_000_000, bucket: 'ephemeral', putObject: async ({ Key, Body }) => {
    if (objects.size >= 16 || storedBytes + Body.length > 12 * 1024 * 1024) throw Error('image capacity reached');
    storedBytes += Body.length; objects.set(Key, Buffer.from(Body)); return { created: true };
  } });
  const pendingImages = { ...images, async get(key) {
    const bytes = objects.get(key); if (!bytes) throw Error('not found'); return bytes;
  }, async listAccountObjects(userId, ownedKeys) {
    if (!Array.isArray(ownedKeys) || ownedKeys.some(key => !isPrivateAccountMediaKey(key, userId)))
      throw Error('invalid synthetic media inventory');
    return [...new Set([...ownedKeys, ...[...objects.keys()].filter(key => isPrivateAccountMediaKey(key, userId))])];
  }, async delete(key, userId) {
    if (!isPrivateAccountMediaKey(key, userId)
        || (key.startsWith('legacy-event-images/') && typeof userId !== 'string')) throw Error('invalid synthetic media owner');
    const bytes = objects.get(key);
    if (bytes) { storedBytes -= bytes.length; objects.delete(key); }
  } };
  // Populate only fixed fictional examples, through the same private image pipeline.
  const seeded = seed ? (async () => {
    const student = repository.profiles.get('student'), admin = repository.profiles.get('admin');
    for (const [title, category, color] of [
      ['Сборник задач', 'Учёба', '#4765a6'], ['Цветные карандаши', 'Творчество', '#a65383'],
      ['Настольная лампа', 'Вещи', '#258276'],
    ]) {
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="' + color + '"/><rect x="215" y="65" width="210" height="270" rx="18" fill="#f3d9a1"/><path d="M250 145h140m-140 32h110" stroke="#875d38" stroke-width="10" stroke-linecap="round"/></svg>');
      const bytes = await sharp(svg).png().toBuffer();
      const image = await images.put({ userId: student.id, bytes, contentType: 'image/png',
        beforeWrite: key => repository.registerPendingImage(student.id, key) });
      const row = await repository.createListing({ user_id: student.id, school_id: student.school_id,
        title, category, description: 'Вымышленный пример для проверки стенда.', price_text: 'Бесплатно',
        is_event: false, event_date: null, event_time: null, event_type: null, max_seats: 0,
        image_key: image.key, photo_status: 'pending', status: 'pending' });
      if (!row.id || !await repository.moderateListingPhoto(row.id, student.school_id, admin.id, 'approved')
          || !await repository.moderateListing(row.id, student.school_id, admin.id, 'active')) throw Error('seed failed');
    }
    const council = repository.profiles.get('council');
    const event = await repository.createListing({ user_id: council.id, school_id: council.school_id,
      title: 'Выставка школьных работ', description: 'Встреча в библиотеке.', category: 'Мероприятия',
      price_text: 'Бесплатно', is_event: true, event_date: new Date(Date.now() + 86400000 * 7).toISOString().slice(0,10),
      event_time: '15:00', event_type: 'request', max_seats: 0, image_key: null, photo_status: 'none', status: 'pending' });
    if (!event.id || !await repository.moderateListing(event.id, council.school_id, admin.id, 'active')) throw Error('event seed failed');
    const news = await repository.publishSchoolAnnouncement({ schoolId: admin.school_id, authorId: admin.id,
      title: 'Неделя чтения', body: 'В библиотеке открылась выставка книг.', kind: 'news', eventStartsAt: null });
    const poll = await repository.publishSchoolPoll({ schoolId: admin.school_id, authorId: admin.id,
      question: 'Какую выставку устроим?', options: ['Книги','Рисунки'], closesAt: new Date(Date.now() + 86400000).toISOString() });
    if (!news.ok || !poll.ok) throw Error('pulse seed failed');
  })() : Promise.resolve();
  // Avoid an unhandled rejection before the first request; requests still fail closed.
  seeded.catch(() => {});
  const guard = createSuspensionWriteGuard({ authenticate, resolveActor, repository });
  // Fictional mail delivery for the normal role-verification service.
  const roleMail = new Map();
  const verifiedAuthenticate = req => {
    const identity = authenticate(req);
    if (!identity) return null;
    const binding = createHash('sha256').update(sessionId(req)).digest('hex');
    const actor = { ...identity, session_binding: binding, email: identity.subject + '@example.invalid' };
    const confirmedAt = stepUpCookie.read(req, actor);
    return confirmedAt ? { ...actor, step_up_confirmed_at: confirmedAt } : actor;
  };
  const listingsApi = guard(createListingsApi({ authenticate: verifiedAuthenticate, resolveActor, repository, pendingImages,
    sendRoleVerificationEmail: async ({ to, code }) => { roleMail.set(to, { code, expires: Date.now() + 600000 }); },
    stepUpCookie, verificationKey: randomBytes(32), sendStepUpEmail: async ({ to, code }) => {
      stepUpMail.set(to, { code, expires: Date.now() + 600000 });
    }, safetyKey: randomBytes(32).toString('hex') }));
  const previewListingsApi = (req) => listingsApi(req, { token: { access_token: 'synthetic-preview-only-token' } });
  const mediaApi = guard(createMediaApi({ authenticate, resolveActor, repository, pendingImages }));
  const handler = createRequestHandler({ listingsApi: previewListingsApi, mediaApi, getReadiness: () => ({
    mode: 'synthetic-ephemeral-preview', ready: true, production_ready: false,
  }) });
  const cookie = token => 'volna_preview=' + token + '; HttpOnly; SameSite=Strict; Path=/'
    + (local ? '' : '; Secure') + (token ? '; Max-Age=3600' : '; Max-Age=0');
  const admit = createPreviewRequestBudget();
  const server = createServer({ maxHeaderSize: 16384, requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const release = admit();
    if (!release) {
      res.writeHead(429, { 'cache-control': 'no-store', 'retry-after': '60', connection: 'close' });
      return res.end();
    }
    res.once('finish', release);
    res.once('close', release);
    const end = status => { res.writeHead(status, { 'cache-control': 'no-store' }); res.end(); };
    try {
      await seeded;
      const requestPath = new URL(req.url, origin).pathname;
      const topNavigation = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate'
        && req.headers['sec-fetch-dest'] === 'document';
      const oauthReturn = bridge && topNavigation && ['/auth/yandex/callback','/'].includes(requestPath);
      if (req.headers.host !== publicUrl.host || (req.headers['sec-fetch-site']
        && !['same-origin','none'].includes(req.headers['sec-fetch-site']) && !oauthReturn)) return end(403);
      const auth = /^Basic ([A-Za-z0-9+/]+={0,2})$/.exec(req.headers.authorization || '');
      const decoded = auth ? Buffer.from(auth[1], 'base64') : Buffer.alloc(0);
      if (!auth || decoded.toString('base64') !== auth[1] || !timingSafeEqual(digest(decoded), expected)) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="Synthetic preview"', 'cache-control': 'no-store' });
        return res.end();
      }
      if (!['GET','HEAD'].includes(req.method) && req.headers.origin !== origin) return end(403);
      if (Number(req.headers['content-length'] || 0) > 5 * 1024 * 1024) return end(413);
      const url = new URL(req.url, origin);
      if (url.origin !== origin || /\\|%(?:2f|5c|25|2e)/i.test(req.url.split('?')[0])) return end(400);
      res.setHeader('cache-control', 'no-store');
      const current = sessions.get(sessionId(req));
      if (bridge && current?.sourceKey) req[verifiedAccount] = await bridge.verify(req);
      if (bridge && url.pathname === '/auth/yandex/real-start' && req.method === 'GET') {
        const result = await bridge.start(req); res.writeHead(result.status, result.headers); return res.end();
      }
      if (bridge && url.pathname === '/auth/yandex/callback' && req.method === 'GET') {
        const { response, key } = await bridge.callback(req);
        if (!key) { res.writeHead(response.status, response.headers); return res.end(); }
        let account = externalAccounts.get(key);
        for (const [k,v] of sessions) if (v.expires <= Date.now()) sessions.delete(k);
        if ((!account && (newIdentities.size >= 20 || externalAccounts.size >= 20)) || sessions.size >= 100
            || (account && !newIdentities.has(account))) return end(503);
        if (!account) {
          account = 'new-' + randomBytes(16).toString('hex');
          externalAccounts.set(key, account); externalIds.add(account); newIdentities.add(account);
        }
        sessions.delete(sessionId(req));
        const token = randomBytes(32).toString('hex');
        sessions.set(token, { account, sourceKey:key, expires:Date.now() + 3600000 });
        const cookies = [...response.headers['set-cookie'], cookie(token)];
        res.writeHead(response.status, { ...response.headers, 'set-cookie':cookies }); return res.end();
      }
      if (current?.sourceKey && url.pathname.startsWith('/preview/link')) return end(403);
      if (await recovery(req, res)) return;
      if (url.pathname === '/preview/staff') return await staff(req, res);
      if (!local) res.setHeader('strict-transport-security', 'max-age=31536000');
      if (url.pathname === '/sw.js') return end(404);
      if (url.pathname === '/pwa.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }); return res.end('/* Preview: service workers disabled. */');
      }
      if (url.pathname === '/auth/yandex/start' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
        // These identifiers are generated by this process, never supplied by users.
        const returning = [...newIdentities].filter(id => !externalIds.has(id)).map((id, index) => {
          const profile = repository.profiles.get(id);
          const state = profile ? (profile.active ? 'профиль одобрен' : 'доступ ограничен') : 'без профиля или на проверке';
          return '<button name="account" value="' + id + '">Тестовый аккаунт ' + (index + 1) + ' · ' + state + '</button> ';
        }).join('');
        return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><h1>Синтетический вход</h1>' + (bridge ? '<p><a href="/auth/yandex/real-start">Войти через Яндекс ID в отдельный тестовый профиль</a>. Только для согласованной проверки взрослым.</p>' : '') + '<p>Только тестовые аккаунты. Не вводите личные данные.</p><form method="post" action="/preview/login"><button name="account" value="student">Ученик</button> <button name="account" value="second">Второй ученик</button> <button name="account" value="admin">Администратор</button> <button name="account" value="council">Совет</button> <button name="account" value="new">Новый тестовый аккаунт</button> ' + returning + '</form><p><a href="/preview/mail">Тестовая почта текущей сессии</a></p><p><a href="/preview/step-up-mail">Код подтверждения действий</a></p><p><a href="/preview/staff">Сводка штаба (войдите администратором)</a></p><p><a href="/preview/link">Связать старый тестовый аккаунт</a></p><p><a href="/preview/recovery">Восстановление тестового аккаунта</a></p></html>');
      }
      if (url.pathname === '/preview/login' && req.method === 'POST') {
        let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 128) return end(413); }
        let account = new URLSearchParams(body).get('account');
        if (externalIds.has(account)) return end(403);
        if (account === 'new') {
          if (newIdentities.size >= 20) return end(503);
          account = 'new-' + randomBytes(16).toString('hex'); newIdentities.add(account);
        } else if (!repository.profiles.get(account)?.active
          && !(newIdentities.has(account) && !repository.profiles.has(account))) return end(400);
        for (const [k,v] of sessions) if (v.expires <= Date.now()) sessions.delete(k);
        if (sessions.size >= 100) return end(503);
        sessions.delete(sessionId(req));
        const token = randomBytes(32).toString('hex');
        sessions.set(token, { account, expires: Date.now() + 3600000 });
        res.writeHead(303, { location: '/', 'set-cookie': cookie(token) }); return res.end();
      }
      if (url.pathname === '/preview/step-up-mail' && req.method === 'GET') {
        const identity = authenticate(req), row = stepUpMail.get(identity?.subject + '@example.invalid');
        res.writeHead(row && row.expires > Date.now() ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end(row && row.expires > Date.now() ? 'Тестовый код: ' + row.code : 'Нет тестовых писем');
      }
      if (url.pathname === '/preview/mail' && req.method === 'GET') {
        const identity = authenticate(req), row = roleMail.get(identity?.subject + '@example.invalid');
        res.writeHead(row && row.expires > Date.now() ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end(row && row.expires > Date.now() ? 'Тестовый код: ' + row.code : 'Нет тестовых писем');
      }
      if (url.pathname === '/auth/yandex/logout' && req.method === 'POST') {
        if (bridge) {
          const result = await bridge.logout(req);
          if (result.status !== 204) { res.writeHead(result.status, result.headers); return res.end(JSON.stringify(result.body)); }
          sessions.delete(sessionId(req)); res.writeHead(200, { 'set-cookie':[cookie(''), result.headers['set-cookie']], 'content-type':'application/json' });
        } else {
          sessions.delete(sessionId(req)); res.writeHead(200, { 'set-cookie':cookie(''), 'content-type':'application/json' });
        }
        return res.end('{"ok":true}');
      }
      if (await syntheticLink.handle(req, res)) return;
      if (url.pathname === '/preview/recovery' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'" });
        return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><h1>Восстановление тестового аккаунта</h1><p>Только синтетические данные. Сначала войдите через <a href="/auth/yandex/start">тестовый вход</a>.</p><button id="confirm">Подтвердить тестовый вход</button> <button id="request" disabled>Создать обращение</button><p id="status" role="status"></p><script src="/preview/recovery.js"></script></html>');
      }
      if (url.pathname === '/preview/recovery.js' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        return res.end(await (await import('node:fs/promises')).readFile(new URL('./recovery-ui.js', import.meta.url)));
      }
      if (url.pathname.startsWith('/preview/') || url.pathname.startsWith('/local/')) return end(404);
      await handler(req, res);
    } catch { if (!res.headersSent) end(503); else res.destroy(); }
  });
  server.keepAliveTimeout = 5000;
  server.maxConnections = 64;
  return server;
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  const env = process.env;
  const host = env.FAM_RU_PREVIEW_BIND || '127.0.0.1';
  if (!['127.0.0.1','0.0.0.0'].includes(host) || (host === '0.0.0.0' && env.FAM_RU_PREVIEW_TRUST_TLS_PROXY !== '1'))
    throw Error('public bind requires explicit TLS proxy configuration');
  const port = Number(env.PORT || 4178);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('invalid port');
  if (env.FAM_RU_PREVIEW_REAL_YANDEX && env.FAM_RU_PREVIEW_REAL_YANDEX !== '1') throw Error('invalid Yandex opt-in');
  const yandexConfig = env.FAM_RU_PREVIEW_REAL_YANDEX === '1' ? {
    clientId:env.FAM_RU_YANDEX_CLIENT_ID, sessionSecret:env.FAM_RU_PREVIEW_YANDEX_SESSION_SECRET,
  } : undefined;
  createSyntheticPreview({ origin: env.FAM_RU_PREVIEW_ORIGIN, accessToken: env.FAM_RU_PREVIEW_ACCESS_TOKEN,
    trustedTlsProxy: env.FAM_RU_PREVIEW_TRUST_TLS_PROXY === '1', yandexConfig }).listen(port, host);
}
