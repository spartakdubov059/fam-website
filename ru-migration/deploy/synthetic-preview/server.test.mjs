import test from 'node:test';
import './yandex-preview-bridge.test.mjs';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createSyntheticPreview } from './server.mjs';
import { createPreviewRepository } from './repository.mjs';
const sharp = createRequire(new URL('../../app/backend/package.json', import.meta.url))('sharp');

test('message moderation and sender history retain every page and school scope', async t => {
  const start = Date.UTC(2026, 11, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const repo = createPreviewRepository(), school = 'synthetic-school';
  const sender = repo.profiles.get('student').id, receiver = repo.profiles.get('second').id;
  const ids = [];
  for (let i = 0; i < 60; i++) {
    t.mock.timers.setTime(start + i * 60001);
    const result = await repo.createPendingMessage({ sender_id: sender, receiver_id: receiver,
      school_id: school, body: 'Синтетическое сообщение', submission_id: randomUUID() });
    assert.equal(result.status, 'pending'); ids.push(result.id);
  }
  const first = await repo.listPendingMessages(school);
  assert.equal(first.length, 51);
  const { formatMessageCursor } = await import('../../app/backend/services/message-page-cursor.mjs');
  const after = formatMessageCursor(first[49].cursor_micros, first[49].id);
  const next = await repo.listPendingMessages(school, after);
  assert.deepEqual([...first.slice(0, 50), ...next].map(r => r.id), ids);
  assert.deepEqual(await repo.listPendingMessages('other-school', after), []);
  const own = await repo.listOwnPendingMessagesPage(sender, school);
  assert.deepEqual(own.messages.map(r => r.id), [...ids].reverse());
  assert.deepEqual((await repo.listOwnPendingMessagesPage(receiver, school)).messages, []);
  t.mock.timers.setTime(start + 31 * 86400000);
  assert.deepEqual(await repo.listPendingMessages(school), []);
  assert.deepEqual((await repo.listOwnPendingMessagesPage(sender, school)).messages, []);
});

test('board search and cursor match the school feed across pages', async () => {
  const repo = createPreviewRepository(), school = 'synthetic-school', ids = [];
  for (let i = 0; i < 101; i++) {
    const r = await repo.createListing({ user_id: randomUUID(), school_id: school, title: 'Книга ' + i,
      description: 'Учебный пример', category: 'Учёба', price_text: 'Бесплатно', is_event: false, status: 'active' });
    assert.ok(r.id); ids.push(r.id);
  }
  const event = await repo.createListing({ user_id: randomUUID(), school_id: school, title: 'Встреча',
    description: 'Школьное событие', category: 'Афиша', price_text: 'Вход свободный', is_event: true, status: 'active' });
  const first = await repo.listActiveListingsPage(school, { search: 'бесплатно' });
  assert.equal(first.listings.length, 100); assert.ok(first.next_cursor);
  const next = await repo.listActiveListingsPage(school, { search: 'бесплатно', before: first.next_cursor });
  assert.equal(next.listings.length, 1); assert.equal(next.next_cursor, null);
  assert.deepEqual(new Set([...first.listings, ...next.listings].map(r => r.id)), new Set(ids));
  assert.deepEqual((await repo.listActiveListingsPage(school, { category: 'Афиша' })).listings.map(r => r.id), [event.id]);
  assert.equal((await repo.listActiveListingsPage(school, { search: 'учёба' })).listings.length, 100);
  assert.equal((await repo.listActiveListingsPage('other-school')).listings.length, 0);
});

test('school event review pages retain tied timestamps and school scope', async () => {
  const repo = createPreviewRepository(), school = 'synthetic-school';
  const admin = repo.profiles.get('admin');
  const event = await repo.createListing({ user_id: admin.id, school_id: school, title: 'Тестовое событие',
    is_event: true, event_type: 'request', status: 'active' });
  assert.ok(event.id);
  for (let i = 0; i < 101; i++) {
    const id = randomUUID();
    repo.profiles.set('fixture-' + i, { id, school_id: school, role: 'student', active: true });
    assert.equal((await repo.registerForEvent(event.id, id, school)).status, 'pending');
  }
  const first = await repo.listPendingEventReviewsPage(school);
  assert.equal(first.applications.length, 100); assert.ok(first.next_cursor);
  const next = await repo.listPendingEventReviewsPage(school, first.next_cursor);
  assert.equal(next.applications.length, 1); assert.equal(next.next_cursor, null);
  assert.equal(new Set([...first.applications, ...next.applications].map(r => r.user_id)).size, 101);
  assert.deepEqual((await repo.listPendingEventReviewsPage('other-school')).applications, []);
});

test('poll history paginates across daily quotas without exposing other schools', async t => {
  const start = Date.UTC(2026, 11, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const repository = createPreviewRepository();
  const input = { schoolId: 'synthetic-school', authorId: repository.profiles.get('admin').id,
    question: 'Тестовый опрос', options: ['Первый', 'Второй'], closesAt: new Date(start + 6 * 86400000).toISOString() };
  const ids = [];
  for (let day = 0; day < 2; day++) {
    if (day) t.mock.timers.setTime(start + 25 * 3600000);
    for (let i = 0; i < 2; i++) {
      const result = await repository.publishSchoolPoll(input);
      assert.equal(result.ok, true); ids.push(result.id);
    }
    assert.equal((await repository.publishSchoolPoll(input)).code, 'daily_poll_limit');
  }
  const user = repository.profiles.get('student').id;
  const first = await repository.listSchoolPulse(input.schoolId, user);
  assert.equal(first.polls.length, 3); assert.ok(first.polls_next_cursor);
  const next = await repository.listSchoolPollPage(input.schoolId, user, first.polls_next_cursor);
  assert.equal(next.polls.length, 1); assert.equal(next.next_cursor, null);
  assert.deepEqual(new Set([...first.polls, ...next.polls].map(p => p.id)), new Set(ids));
  assert.deepEqual((await repository.listSchoolPollPage('other-school', user, first.polls_next_cursor)).polls, []);
});
test('synthetic preview runs the real listing, photo, moderation and favorite APIs', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const call = (path, { method = 'GET', cookie, body, type, auth = true, requestOrigin = origin } = {}) => new Promise((resolve, reject) => {
    const headers = { host: new URL(origin).host, ...(auth ? { authorization } : {}),
      ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { origin: requestOrigin } : {}),
      ...(type ? { 'content-type': type } : body !== undefined ? { 'content-type': 'application/json' } : {}) };
    const req = request({ hostname: '127.0.0.1', port, path: new URL(path, origin).pathname + new URL(path, origin).search, method, headers }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => {
        const bytes = Buffer.concat(chunks); let data; try { data = JSON.parse(bytes); } catch { data = bytes; }
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject); req.end(body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
  });
  const login = async account => {
    const r = await call('/preview/login', { method: 'POST', type: 'application/x-www-form-urlencoded', body: 'account=' + account });
    assert.equal(r.status, 303); return r.headers['set-cookie'][0].split(';')[0];
  };
  try {
    assert.equal((await call('/', { auth: false })).status, 401);
    assert.equal((await call('/preview/login', { method: 'POST', requestOrigin: 'https://other.invalid' })).status, 403);
    assert.equal((await call('/')).status, 200);
    const student = await login('student'), admin = await login('admin'), second = await login('second');
    assert.equal((await call('/preview/staff', { cookie: student })).status, 403);
    assert.equal((await call('/preview/staff', { method: 'POST', cookie: student,
      type: 'application/x-www-form-urlencoded', body: 'action=queue-check' })).status, 403);
    const checked = await call('/preview/staff', { method: 'POST', cookie: admin,
      type: 'application/x-www-form-urlencoded', body: 'action=queue-check' });
    assert.equal(checked.status, 200);
    assert.match(checked.data.toString(), /completed/);
    assert.match(checked.data.toString(), /Служебная очередь проверена/);
    const refresh = () => call('/preview/staff', { method: 'POST', cookie: admin, type: 'application/x-www-form-urlencoded', body: 'action=refresh' });
    const firstReport = await refresh();
    assert.equal(firstReport.status, 200);
    const reportHtml = firstReport.data.toString();
    assert.match(reportHtml, /Сводка|сводка/);
    const ideaId = /name="id" value="([a-f0-9]{64})"/.exec(reportHtml)?.[1];
    // An empty board produces a proposal before any listings are created.
    assert.ok(ideaId);
    const review = () => call('/preview/staff', { method: 'POST', cookie: admin, type: 'application/x-www-form-urlencoded', body: 'action=review&id=' + ideaId + '&decision=approved' });
    assert.equal((await review()).status, 200);
    assert.equal((await review()).status, 409);
    assert.equal((await refresh()).status, 200);
    assert.doesNotMatch((await call('/preview/staff', { cookie: admin })).data.toString(), new RegExp(ideaId));

    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#4682b4' } }).png().toBuffer();
    const avatar = await call('/api/v1/avatars/media/pending', { method: 'POST', cookie: student, type: 'image/png', body: png });
    assert.equal(avatar.status, 201, JSON.stringify(avatar.data));
    const avatarRequest = await call('/api/v1/me/avatar', { method: 'POST', cookie: student, body: { image_key: avatar.data.image.key } });
    assert.equal(avatarRequest.status, 202, JSON.stringify(avatarRequest.data));
    const avatarId = avatarRequest.data.request_id, avatarPhoto = '/api/v1/avatars/' + avatarId + '/photo';
    assert.equal((await call(avatarPhoto, { cookie: second })).status, 403);
    assert.equal((await call('/api/v1/avatars/moderation', { cookie: student })).status, 403);
    const avatarQueue = await call('/api/v1/avatars/moderation', { cookie: admin });
    assert.equal(avatarQueue.data.requests[0].id, avatarId);
    assert.equal((await call(avatarPhoto, { cookie: admin })).status, 200);
    assert.equal((await call('/api/v1/avatars/' + avatarId + '/moderation', { method: 'PATCH', cookie: student, body: { decision: 'approve' } })).status, 403);
    assert.equal((await call('/api/v1/avatars/' + avatarId + '/moderation', { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 200);
    assert.equal((await call('/api/v1/me', { cookie: student })).data.profile.avatar_url, avatarPhoto);
    assert.equal((await call(avatarPhoto, { cookie: student })).status, 200);
    assert.equal((await call(avatarPhoto, { cookie: second })).status, 404);
    const upload = await call('/api/v1/media/pending', { method: 'POST', cookie: student, type: 'image/png', body: png });
    assert.equal(upload.status, 201, JSON.stringify(upload.data));
    const created = await call('/api/v1/listings', { method: 'POST', cookie: student,
      body: { title: 'Сборник', description: 'Задачи по математике', category: 'Учёба', image_key: upload.data.image.key } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.id, path = '/api/v1/listings/' + id;
    assert.equal((await call('/api/v1/listings', { cookie: second })).data.listings.length, 0);
    assert.equal((await call(path + '/moderation', { method: 'PATCH', cookie: student, body: { decision: 'approve' } })).status, 403);
    assert.equal((await call(path + '/moderation', { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 404);
    assert.equal((await call(path + '/photo', { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 200);
    assert.equal((await call(path + '/moderation', { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 200);
    assert.equal((await call('/api/v1/listings?category=Учёба', { cookie: second })).data.listings[0].id, id);
    assert.equal((await call(path + '/favorite', { method: 'PUT', cookie: second })).status, 200);
    assert.deepEqual((await call('/api/v1/favorites', { cookie: second })).data.favorite_ids, [id]);
    const photo = await call(path + '/photo', { cookie: second });
    assert.equal(photo.status, 200); assert.equal(photo.headers['content-type'], 'image/webp');
    const message = await call(path + '/contact', { method: 'POST', cookie: second, body: { body: 'Здравствуйте!' } });
    assert.equal(message.status, 201, JSON.stringify(message.data)); assert.equal(message.data.status, 'pending');
    assert.equal((await call('/api/v1/messages', { cookie: student })).data.messages.length, 0);
    const queue = await call('/api/v1/messages/moderation', { cookie: admin });
    assert.equal(queue.status, 200); assert.equal(queue.data.messages.length, 1);
    assert.equal((await call('/api/v1/messages/moderation/' + message.data.id, { method: 'PATCH', cookie: admin, body: { decision: 'approve' } })).status, 200);
    assert.equal((await call('/api/v1/messages', { cookie: student })).data.messages.length, 1);
    const read = cookie => call('/api/v1/messages/read', { method: 'POST', cookie,
      body: { expected_account_id: cookie === student ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222',
        message_ids: [message.data.id, message.data.id] } });
    assert.equal((await read(second)).data.updated, 0);
    assert.equal((await read(student)).data.updated, 1);
    assert.equal((await call('/api/v1/messages', { cookie: student })).data.messages[0].is_read, true);
    const rejected = await call(path + '/contact', { method: 'POST', cookie: second, body: { body: 'Тестовое сообщение' } });
    assert.equal(rejected.status, 201);
    assert.equal((await call('/api/v1/messages/moderation/' + rejected.data.id, { method: 'PATCH', cookie: admin,
      body: { decision: 'reject' } })).status, 200);
    const results = await call('/api/v1/messages/review-results', { cookie: second });
    assert.equal(results.status, 200);
    assert.equal(results.data.results[0].message_id, rejected.data.id);
    assert.equal('body' in results.data.results[0], false);
    assert.deepEqual((await call('/api/v1/messages/review-results', { cookie: student })).data.results, []);
    assert.equal((await call('/api/v1/school/admin/overview', { cookie: student })).status, 403);
    const overview = await call('/api/v1/school/admin/overview', { cookie: admin });
    assert.equal(overview.status, 200);
    assert.ok(overview.data.users.some(p => p.role === 'school_admin'));
    assert.ok(overview.data.listings.some(p => p.id === id));
    assert.ok(overview.data.audit.some(a => a.action === 'message_rejected'));
    const page = await call('/api/v1/messages?page=0', { cookie: student });
    assert.equal(page.status, 200); assert.equal(page.data.messages.length, 1);
    assert.equal((await call('/api/v1/messages?page=0', { cookie: admin })).data.messages.length, 0);
    const own = await call('/api/v1/me/listings?summary=1', { cookie: student });
    assert.equal(own.status, 200); assert.equal(own.data.listings[0].id, id);
    assert.equal((await call('/api/v1/me/listings?summary=1', { cookie: second })).data.listings.length, 0);
    assert.equal((await call(path, { method: 'DELETE', cookie: second })).status, 404);
    const removed = await call(path, { method: 'DELETE', cookie: student });
    assert.equal(removed.status, 200); assert.equal(removed.data.image_cleanup, 'complete');
    assert.equal((await call('/api/v1/favorites', { cookie: second })).data.favorite_ids.length, 0);
    assert.equal((await call(path + '/photo', { cookie: second })).status, 404);
    assert.equal((await call('/api/v1/me/listings/' + id, { cookie: student })).data.exists, false);
    const original = (await call('/api/v1/me', { cookie: student })).data.profile;
    const update = { expected_revision: original.profile_revision, first_name: 'Новый', last_name: 'Тест',
      person_type: 'school_staff', class_name: '', staff_position: 'Учитель', role: 'school_admin' };
    const edited = await call('/api/v1/me', { method: 'PATCH', cookie: student, body: update });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.profile.role, 'student');
    assert.equal(edited.data.profile.staff_verification_status, 'pending');
    assert.equal((await call('/api/v1/me', { method: 'PATCH', cookie: student, body: update })).status, 409);
    assert.equal((await call('/api/v1/staff-verifications', { cookie: student })).status, 403);
    const pending = await call('/api/v1/staff-verifications', { cookie: admin });
    assert.equal(pending.data.requests[0].user_id, original.id);
    const reviewPath = '/api/v1/staff-verifications/' + original.id;
    assert.equal((await call(reviewPath, { method: 'PATCH', cookie: student, body: { decision: 'approved' } })).status, 403);
    assert.equal((await call(reviewPath, { method: 'PATCH', cookie: admin, body: { decision: 'approved' } })).status, 200);
    assert.equal((await call('/api/v1/me', { cookie: student })).data.profile.staff_verification_status, 'approved');
    assert.equal((await call('/api/v1/me', { cookie: second })).data.profile.first_name, 'Второй');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('seeded preview exposes fictional photos and disables service workers', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method = 'GET', extra = {}) => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method,
      headers: { host: new URL(origin).host, authorization, ...extra } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString()
      }));
    }); req.on('error', reject); req.end(method === 'POST' ? 'account=student' : undefined);
  });
  try {
    const login = await call('/preview/login', 'POST', { origin, 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(login.status, 303);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const feed = await call('/api/v1/listings', 'GET', { cookie });
    assert.equal(JSON.parse(feed.body).listings.length, 3);
    assert.equal(JSON.parse(feed.body).listings.filter(row => row.photo_url).length, 3);
    assert.equal((await call('/sw.js')).status, 404);
    assert.match((await call('/pwa.js')).body, /disabled/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('school pulse enforces staff roles and one vote per synthetic account', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method, cookie, body, type = 'application/json') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { host: new URL(origin).host,
      authorization, origin, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': type } : {}) } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => {
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    }); req.on('error', reject); req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  const login = async account => (await call('/preview/login', 'POST', null, 'account=' + account,
    'application/x-www-form-urlencoded')).headers['set-cookie'][0].split(';')[0];
  try {
    const student = await login('student'), admin = await login('admin');
    const pulse = await call('/api/v1/pulse', 'GET', student);
    assert.equal(pulse.status, 200); assert.ok(pulse.data.announcements.some(x => x.title === 'Неделя чтения'));
    const id = pulse.data.polls[0].id;
    const news = { title: 'Новая выставка', body: 'Открылась выставка рисунков.', kind: 'news' };
    assert.equal((await call('/api/v1/pulse/announcements', 'POST', student, news)).status, 403);
    assert.equal((await call('/api/v1/pulse/announcements', 'POST', admin, news)).status, 201);
    assert.equal((await call('/api/v1/pulse/polls/' + id + '/votes', 'POST', student, { choice_index: 0 })).status, 201);
    assert.equal((await call('/api/v1/pulse/polls/' + id + '/votes', 'POST', student, { choice_index: 1 })).status, 409);
    assert.equal((await call('/api/v1/pulse', 'GET', student)).data.polls[0].my_vote, 0);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('public preview requires an explicit trusted HTTPS proxy and secure cookies', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'https://preview.example';
  assert.throws(() => createSyntheticPreview({ origin, accessToken: token }));
  assert.throws(() => createSyntheticPreview({ origin: 'http://preview.example', accessToken: token, trustedTlsProxy: true }));
  const server = createSyntheticPreview({ origin, accessToken: token, trustedTlsProxy: true, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: server.address().port, path: '/preview/login', method: 'POST',
        headers: { host: 'preview.example', origin, authorization: 'Basic ' + Buffer.from('demo:' + token).toString('base64'),
          'content-type': 'application/x-www-form-urlencoded' } }, res => { res.resume(); res.on('end', () => resolve(res)); });
      req.on('error', reject); req.end('account=student');
    });
    assert.equal(result.statusCode, 303);
    assert.match(result.headers['set-cookie'][0], /; Secure;/);
    assert.match(result.headers['strict-transport-security'], /max-age=/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('idea review, private attachments, workflow and notification reads stay scoped', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method = 'GET', cookie, body, type = 'application/json') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { host: new URL(origin).host,
      authorization, origin, ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': type, 'content-length': Buffer.byteLength(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body)) } : {}) } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => {
        const bytes = Buffer.concat(chunks); let data; try { data = JSON.parse(bytes.toString()); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    }); req.on('error', reject); req.end(body === undefined ? undefined : Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body));
  });
  const login = async account => (await call('/preview/login', 'POST', null, 'account=' + account,
    'application/x-www-form-urlencoded')).headers['set-cookie'][0].split(';')[0];
  try {
    const student = await login('student'), second = await login('second'), admin = await login('admin'), council = await login('council');
    const profile = await call('/api/v1/me', 'GET', student);
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#4682b4' } }).png().toBuffer();
    const upload = await call('/api/v1/ideas/media/pending', 'POST', student, png, 'image/png');
    assert.equal(upload.status, 201);
    const created = await call('/api/v1/ideas', 'POST', student, { text: 'Устроить выставку книг', image_keys: [upload.data.image.key] });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const id = created.data.id, base = '/api/v1/school/ideas/' + id;
    assert.equal((await call('/api/v1/me/ideas', 'GET', student)).data.ideas[0].image_count, 1);
    assert.equal((await call('/api/v1/me/ideas', 'GET', second)).data.ideas.length, 0);
    assert.equal((await call('/api/v1/school/ideas', 'GET', council)).data.ideas.length, 0);
    assert.equal((await call('/api/v1/school/ideas', 'GET', admin)).data.ideas.length, 1);
    assert.equal((await call('/api/v1/ideas/' + id + '/images/0', 'GET', second)).status, 404);
    assert.equal((await call('/api/v1/ideas/' + id + '/images/0', 'GET', admin)).status, 200);
    assert.equal((await call(base + '/moderation', 'PATCH', council, { decision: 'approve' })).status, 403);
    assert.equal((await call(base + '/moderation', 'PATCH', admin, { decision: 'approve' })).status, 200);
    assert.equal((await call(base + '/images', 'PATCH', council, { decision: 'approve' })).status, 200);
    const workflow = '/api/v1/school/ideas/workflow/' + id + '/status';
    assert.equal((await call(workflow, 'PATCH', council, { status: 'done' })).status, 404);
    assert.equal((await call(workflow, 'PATCH', council, { status: 'in_progress' })).status, 200);
    assert.equal((await call(workflow, 'PATCH', council, { status: 'done' })).status, 200);
    const key = 'synthetic-notification';
    assert.equal((await call('/api/v1/notification-reads', 'POST', student, { expected_account_id: profile.data.profile.id, notification_keys: [key] })).status, 200);
    assert.deepEqual((await call('/api/v1/notification-reads', 'GET', student)).data.notification_keys, [key]);
    assert.deepEqual((await call('/api/v1/notification-reads', 'GET', second)).data.notification_keys, []);
    assert.equal((await call('/api/v1/ideas/' + id, 'DELETE', second, {})).status, 403);
    assert.equal((await call('/api/v1/ideas/' + id, 'DELETE', admin, {})).status, 400);
    const removed = await call('/api/v1/ideas/' + id, 'DELETE', student, {});
    assert.equal(removed.status, 200); assert.equal(removed.data.image_cleanup, 'complete');
    assert.equal((await call('/api/v1/me/ideas', 'GET', student)).data.ideas.length, 0);
    assert.equal((await call('/api/v1/ideas/' + id + '/images/0', 'GET', admin)).status, 404);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('event registration, review, occupancy and cancellation use the real API', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method = 'GET', cookie, body, type = 'application/json') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { host: new URL(origin).host,
      authorization, origin, ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': type } : {}) } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => {
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    }); req.on('error', reject); req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  const login = async account => (await call('/preview/login', 'POST', null, 'account=' + account,
    'application/x-www-form-urlencoded')).headers['set-cookie'][0].split(';')[0];
  try {
    const student = await login('student'), admin = await login('admin'), council = await login('council');
    const feed = await call('/api/v1/listings?category=' + encodeURIComponent('Афиша'), 'GET', student), event = feed.data.listings.find(x => x.is_event);
    assert.ok(event); const base = '/api/v1/listings/' + event.id;
    assert.equal((await call(base + '/registrations', 'POST', council)).status, 403);
    const reg = await call(base + '/registrations', 'POST', student);
    assert.equal(reg.status, 201); assert.equal(reg.data.registration.status, 'pending');
    assert.equal((await call(base + '/registrations', 'POST', student)).status, 409);
    assert.equal((await call(base + '/occupancy', 'GET', student)).data.taken, 1);
    assert.equal((await call(base + '/registrations', 'GET', student)).data.applicants.length, 0);
    const mine = await call('/api/v1/event-registrations', 'GET', student);
    assert.equal(mine.data.registrations.length, 1);
    const user = (await call('/api/v1/me', 'GET', student)).data.profile.id;
    assert.equal((await call(base + '/registrations/' + user, 'PATCH', student, { decision: 'approve' })).status, 404);
    assert.equal((await call(base + '/registrations/' + user, 'PATCH', admin, { decision: 'approve' })).status, 200);
    assert.equal((await call(base + '/registrations/me', 'DELETE', student)).status, 200);
    assert.equal((await call(base + '/occupancy', 'GET', student)).data.taken, 0);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('new synthetic account verifies its mailbox and requires independent school approval', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method = 'GET', cookie, body, type = 'application/json') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { host: new URL(origin).host,
      authorization, origin, ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': type } : {}) } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => {
        const text = Buffer.concat(chunks).toString(); let data; try { data = JSON.parse(text); } catch { data = text; }
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    }); req.on('error', reject); req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  const login = async account => (await call('/preview/login', 'POST', null, 'account=' + account,
    'application/x-www-form-urlencoded')).headers['set-cookie'][0].split(';')[0];
  try {
    const newcomer = await login('new'), other = await login('new'), admin = await login('admin');
    const loginPage = await call('/auth/yandex/start');
    const accounts = [...loginPage.data.matchAll(/value="(new-[a-f0-9]{32})"/g)].map(match => match[1]);
    assert.equal(accounts.length, 2);
    const resumedOther = await login(accounts[1]);
    assert.equal((await call('/api/v1/profile-requests', 'GET', resumedOther)).status, 200);
    assert.equal((await call('/preview/login', 'POST', null, 'account=new-deadbeef',
      'application/x-www-form-urlencoded')).status, 400);
    const form = { school_id: 'synthetic-school', first_name: 'Тестовый', last_name: 'Участник', class_name: '8А' };
    assert.equal((await call('/api/v1/profile-requests', 'POST', newcomer, form)).status, 403);
    assert.equal((await call('/api/v1/profile-requests/email-verification', 'POST', newcomer, { action: 'send' })).status, 202);
    assert.equal((await call('/preview/mail', 'GET', other)).status, 404);
    const mail = await call('/preview/mail', 'GET', newcomer), code = /\d{6}/.exec(mail.data)?.[0];
    assert.ok(code);
    assert.equal((await call('/api/v1/profile-requests/email-verification', 'POST', newcomer, { action: 'verify', code })).status, 200);
    const request = await call('/api/v1/profile-requests', 'POST', newcomer, form);
    assert.equal(request.status, 202, JSON.stringify(request.data));
    assert.equal((await call('/api/v1/me', 'GET', newcomer)).status, 403);
    const id = request.data.request_id;
    assert.equal((await call('/api/v1/profile-requests/' + id, 'PATCH', newcomer, { decision: 'approve' })).status, 403);
    assert.equal((await call('/api/v1/profile-requests/' + id, 'PATCH', admin, { decision: 'approve' })).status, 200);
    const profile = await call('/api/v1/me', 'GET', newcomer);
    assert.equal(profile.status, 200); assert.equal(profile.data.profile.role, 'student');
    const resumed = await login(accounts[0]);
    assert.equal((await call('/api/v1/me', 'GET', resumed)).data.profile.id, profile.data.profile.id);
    assert.equal((await call('/api/v1/me', 'GET', other)).status, 403);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('synthetic legacy linking requires fresh independent proofs and preserves the source ID', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, body, cookie = '') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST',
      headers: { host: new URL(origin).host, authorization, origin, cookie,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => {
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
        resolve({ status: res.statusCode, data, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] });
      });
    }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const legacyUserId = 'edededed-eded-4ded-8ded-edededed4444';
  try {
    assert.equal((await call('/preview/link')).status, 200);
    assert.equal((await call('/api/v1/account-link/challenge', { legacyUserId })).status, 403);
    const login = await call('/preview/link/login', {}), cookie = login.cookie;
    assert.ok(cookie);
    assert.equal((await call('/api/v1/account-link/challenge', { legacyUserId }, cookie)).status, 403);
    const { code } = (await call('/preview/link/mail', {}, cookie)).data;
    assert.equal((await call('/preview/link/step-up', { code }, cookie)).status, 200);
    const challenge = await call('/api/v1/account-link/challenge', { legacyUserId }, cookie);
    assert.equal(challenge.status, 200);
    const { challengeId } = challenge.data;
    assert.equal((await call('/preview/link/source-proof', { challengeId, password: 'synthetic-only' }, cookie)).status, 403);
    assert.equal((await call('/preview/link/authorize', { challengeId, consent: false }, cookie)).status, 403);
    assert.equal((await call('/preview/link/authorize', { challengeId, consent: true }, cookie)).status, 200);
    assert.equal((await call('/preview/link/source-proof', { challengeId, password: 'wrong' }, cookie)).status, 403);
    const { proof } = (await call('/preview/link/source-proof', { challengeId, password: 'synthetic-only' }, cookie)).data;
    assert.equal((await call('/api/v1/account-link/confirm', { challengeId, legacyProof: proof }, cookie)).status, 200);
    assert.equal((await call('/api/v1/account-link/confirm', { challengeId, legacyProof: proof }, cookie)).status, 403);
    assert.equal((await call('/api/v1/account-link/challenge', { legacyUserId }, cookie)).status, 403);
    const linked = await call('/preview/login', { account: 'legacy-linked' });
    // The preview login accepts form data, as used by the browser.
    assert.equal(linked.status, 400);
    const profile = await new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path: '/preview/login', method: 'POST',
        headers: { host: new URL(origin).host, authorization, origin, 'content-type': 'application/x-www-form-urlencoded' } }, res => {
        res.resume(); res.on('end', () => resolve(res.headers['set-cookie'][0].split(';')[0]));
      }); req.on('error', reject); req.end('account=legacy-linked');
    });
    const me = await new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path: '/api/v1/me',
        headers: { host: new URL(origin).host, authorization, cookie: profile } }, res => {
        let body = ''; res.on('data', x => body += x); res.on('end', () => resolve(JSON.parse(body)));
      }); req.on('error', reject); req.end();
    });
    assert.equal(me.profile.id, legacyUserId);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('recovery intake requires a fresh synthetic session and never links an account', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method = 'GET', cookie = '') => new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
      host: new URL(origin).host, authorization, origin, ...(cookie ? { cookie } : {}),
    } }, res => {
      const chunks = []; res.on('data', x => chunks.push(x)); res.on('end', () => {
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch {}
        resolve({ status: res.statusCode, cookies: res.headers['set-cookie'], data });
      });
    });
    req.on('error', reject); req.end(path === '/preview/login' ? 'account=student' : undefined);
  });
  const cookie = response => response.cookies[0].split(';')[0];
  try {
    assert.equal((await call('/preview/recovery')).status, 200);
    const login = await call('/preview/login', 'POST');
    const session = cookie(login);
    assert.equal((await call('/api/v1/account-recovery/request', 'POST', session)).status, 401);
    const confirmed = await call('/preview/recovery/confirm', 'POST', session);
    assert.equal(confirmed.status, 200);
    const both = session + '; ' + cookie(confirmed);
    const first = await call('/api/v1/account-recovery/request', 'POST', both);
    assert.equal(first.status, 200); assert.equal(first.data.status, 'pending');
    assert.match(first.data.ticket, /^[0-9a-f-]{36}$/);
    const repeated = await call('/api/v1/account-recovery/request', 'POST', both);
    assert.equal(repeated.data.ticket, first.data.ticket);
    const otherLogin = await call('/preview/login', 'POST');
    assert.equal((await call('/api/v1/account-recovery/request', 'POST', cookie(otherLogin) + '; ' + cookie(confirmed))).status, 401);
    assert.equal((await call('/api/v1/me', 'GET', both)).data.profile.role, 'student');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('school admin can restrict and restore synthetic writes after email confirmation', async () => {
  const token = randomBytes(32).toString('base64url'), origin = 'http://127.0.0.1:4264';
  const server = createSyntheticPreview({ origin, accessToken: token, seed: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, authorization = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, method = 'GET', cookie = '', body) => new Promise((resolve, reject) => {
    const req = request({ hostname:'127.0.0.1', port, path, method, headers: {
      host:new URL(origin).host, authorization, origin, ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { 'content-type':'application/json' } : {}),
    } }, res => {
      const chunks=[]; res.on('data', x => chunks.push(x)); res.on('end', () => {
        const text=Buffer.concat(chunks).toString(); let data;
        try { data=JSON.parse(text); } catch { data=text; }
        resolve({ status:res.statusCode, cookies:res.headers['set-cookie'], data });
      });
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const login = async account => {
    const res = await new Promise((resolve,reject) => {
      const req=request({hostname:'127.0.0.1',port,path:'/preview/login',method:'POST',
        headers:{host:new URL(origin).host,authorization,origin,'content-type':'application/x-www-form-urlencoded'}},
      res=>{res.resume();res.on('end',()=>resolve(res));});
      req.on('error',reject);req.end('account='+account);
    });
    return res.headers['set-cookie'][0].split(';')[0];
  };
  try {
    const admin=await login('admin'), student=await login('student');
    assert.equal((await call('/api/v1/suspensions/targets','GET',student)).status,403);
    const targets=await call('/api/v1/suspensions/targets','GET',admin);
    const id=targets.data.targets.find(p=>p.role==='student').id;
    const path='/api/v1/suspensions/'+id, action={action:'issue',duration_hours:24,reason:'Тестовое ограничение записи'};
    assert.equal((await call(path,'PATCH',admin,action)).data.error,'fresh_authentication_required');
    assert.equal((await call('/api/v1/me/step-up/email','POST',admin,{action:'send'})).status,200);
    const mail=await call('/preview/step-up-mail','GET',admin);
    const code=mail.data.match(/\d{6}/)[0];
    const verified=await call('/api/v1/me/step-up/email','POST',admin,{action:'verify',code});
    assert.equal(verified.status,200);
    const confirmed=admin+'; '+verified.cookies[0].split(';')[0];
    assert.equal((await call(path,'PATCH',confirmed,action)).status,201);
    assert.equal((await call('/api/v1/me/suspension','GET',student)).data.suspended,true);
    assert.equal((await call('/api/v1/me','PATCH',student,{})).data.error,'account_suspended');
    assert.equal((await call(path,'PATCH',confirmed,{action:'lift'})).status,200);
    assert.equal((await call('/api/v1/me/suspension','GET',student)).data.suspended,false);
  } finally { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
});

test('role application is verified, independently reviewed and revocable in preview', async () => {
  const token=randomBytes(32).toString('base64url'), origin='http://127.0.0.1:4264';
  const server=createSyntheticPreview({origin,accessToken:token,seed:false});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=server.address().port, authorization='Basic '+Buffer.from('demo:'+token).toString('base64');
  const call=(path,method='GET',cookie='',body)=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,method,headers:{host:new URL(origin).host,authorization,origin,
      ...(cookie?{cookie}:{}),...(body!==undefined?{'content-type':'application/json'}:{})}},res=>{
      const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>{
        const text=Buffer.concat(chunks).toString();let data;try{data=JSON.parse(text);}catch{data=text;}
        resolve({status:res.statusCode,cookies:res.headers['set-cookie'],data});
      });
    });req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
  });
  const login=account=>new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path:'/preview/login',method:'POST',
      headers:{host:new URL(origin).host,authorization,origin,'content-type':'application/x-www-form-urlencoded'}},
      res=>{res.resume();res.on('end',()=>resolve(res.headers['set-cookie'][0].split(';')[0]));});
    req.on('error',reject);req.end('account='+account);
  });
  try {
    const student=await login('student'),admin=await login('admin');
    const application={requested_role:'Участник Ученического совета'};
    assert.equal((await call('/api/v1/role-requests','POST',student,application)).status,403);
    assert.equal((await call('/api/v1/role-requests/email-verification','POST',student,{action:'send'})).status,202);
    const code=(await call('/preview/mail','GET',student)).data.match(/\d{6}/)[0];
    assert.equal((await call('/api/v1/role-requests/email-verification','POST',student,{action:'verify',code})).status,200);
    const submitted=await call('/api/v1/role-requests','POST',student,application);
    assert.equal(submitted.status,202);
    assert.equal((await call('/api/v1/role-requests/review','GET',student)).status,403);
    const queue=await call('/api/v1/role-requests/review','GET',admin);
    const id=queue.data.requests[0].request_id, review='/api/v1/role-requests/'+id;
    assert.equal((await call(review,'PATCH',admin,{decision:'approve'})).status,409);
    assert.equal((await call(review,'PATCH',admin,{action:'start_review'})).status,200);
    assert.equal((await call(review,'PATCH',admin,{decision:'approve'})).status,200);
    assert.equal((await call('/api/v1/me','GET',student)).data.profile.role,'council_member');
    const targets=await call('/api/v1/role-management/targets','GET',admin);
    const target=targets.data.targets.find(x=>x.role==='council_member' && x.first_name==='Тест');
    assert.ok(target);
    assert.equal((await call('/api/v1/me/step-up/email','POST',admin,{action:'send'})).status,200);
    const stepCode=(await call('/preview/step-up-mail','GET',admin)).data.match(/\d{6}/)[0];
    const verified=await call('/api/v1/me/step-up/email','POST',admin,{action:'verify',code:stepCode});
    const confirmed=admin+'; '+verified.cookies[0].split(';')[0];
    assert.equal((await call('/api/v1/role-management/'+target.id,'PATCH',confirmed,{action:'revoke'})).status,200);
    assert.equal((await call('/api/v1/me','GET',student)).data.profile.role,'student');
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
