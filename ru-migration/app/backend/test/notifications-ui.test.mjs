import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeNotifications } from '../../web/notifications.js';

class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.textContent = ''; this.hidden = false; this.disabled = false; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  setAttribute(name, value) { this.attributes[name] = value; }
}

function fixture() {
  const values = Object.fromEntries(['ruOpenNotifications', 'ruNotifications', 'ruNotificationStatus', 'ruNotificationList', 'ruNotificationBadge', 'ruNotificationRefresh', 'ruNotificationMarkAll', 'ruNotificationClear', 'ruChatBadge']
    .map(id => [id, new FakeNode(id)]));
  values.ruNotifications.hidden = true;
  values.ruNotificationBadge.hidden = true;
  return { document: { getElementById: id => values[id] || null, createElement: tag => new FakeNode(tag) }, values };
}

test('a session change during notification loading never renders the mixed feed', async () => {
  const { document, values } = fixture();
  let profileReads = 0;
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await initializeNotifications({ document, fetchImpl: async url => {
    if (url === '/api/v1/me') return reply({ profile: {
      id: ++profileReads === 1 ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222', role: 'student',
    } });
    if (url === '/api/v1/notifications/messages') return reply({ messages: [], unread_badge_count: 0 });
    if (url === '/api/v1/notifications/listings') return reply({ listings: [] });
    if (url === '/api/v1/role-requests') return reply({ request: null });
    if (url === '/api/v1/notification-reads') return reply({ notification_keys: [] });
    throw Error('unexpected request');
  } });
  assert.equal(values.ruNotificationList.children.length, 0);
  assert.equal(values.ruNotificationBadge.hidden, true);
  assert.match(values.ruNotificationStatus.textContent, /Сеанс изменился/);
});

test('unconfirmed notification session clears previously displayed data', async () => {
  const { document, values } = fixture();
  let profileReads = 0, fail = false;
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await initializeNotifications({ document, fetchImpl: async url => {
    if (url === '/api/v1/me') {
      if (fail && ++profileReads % 2 === 0) throw Error('offline');
      if (!fail) profileReads++;
      return reply({ profile: { id: '11111111-1111-4111-8111-111111111111', role: 'student' } });
    }
    if (url === '/api/v1/notifications/messages') return reply({ messages: [], unread_badge_count: 0 });
    if (url === '/api/v1/notifications/listings') return reply({ listings: [] });
    if (url === '/api/v1/role-requests') return reply({ request: null });
    if (url === '/api/v1/notification-reads') return reply({ notification_keys: [] });
    throw Error('unexpected request');
  } });
  assert.ok(values.ruNotificationList.children.length > 0);
  fail = true;
  await values.ruOpenNotifications.listeners.click();
  assert.equal(values.ruNotificationList.children.length, 0);
  assert.equal(values.ruNotificationBadge.hidden, true);
  assert.match(values.ruNotificationStatus.textContent, /Не удалось подтвердить сеанс/);
});

test('back navigation hides notifications until the original session is confirmed', async () => {
  const { document, values } = fixture(), events = {};
  const owner = '11111111-1111-4111-8111-111111111111';
  let session = owner, release;
  document.defaultView = { addEventListener(name, fn) { events[name] = fn; } };
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await initializeNotifications({ document, fetchImpl: async url => {
    if (url === '/api/v1/me' && release === null) return new Promise(resolve => {
      release = () => resolve(reply({ profile: { id: session, role: 'student' } }));
    });
    if (url === '/api/v1/me') return reply({ profile: { id: session, role: 'student' } });
    if (url === '/api/v1/notifications/messages') return reply({ messages: [], unread_badge_count: 0 });
    if (url === '/api/v1/notifications/listings') return reply({ listings: [] });
    if (url === '/api/v1/role-requests') return reply({ request: null });
    if (url === '/api/v1/notification-reads') return reply({ notification_keys: [] });
    throw Error('unexpected request');
  } });
  await values.ruOpenNotifications.listeners.click();
  assert.equal(values.ruNotifications.hidden, false);
  events.pagehide();
  assert.equal(values.ruNotifications.hidden, true);
  assert.equal(values.ruNotificationList.children.length, 0);
  release = null;
  const restoring = events.pageshow();
  assert.equal(values.ruNotifications.hidden, true);
  release(); await restoring;
  assert.equal(values.ruNotifications.hidden, false);
  events.pagehide(); release = null;
  const changed = events.pageshow();
  session = '44444444-4444-4444-8444-444444444444';
  release(); await changed;
  assert.equal(values.ruNotifications.hidden, true);
  assert.equal(values.ruNotificationList.children.length, 0);
  assert.equal(values.ruNotificationBadge.hidden, true);
});

test('a stalled optional notification read does not block the rest of the feed', async () => {
  const { document, values } = fixture();
  let signal;
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await initializeNotifications({ document, readTimeoutMs: 10, fetchImpl: async (url, init) => {
    if (url === '/api/v1/me') return reply({ profile: { id: '11111111-1111-4111-8111-111111111111', role: 'student' } });
    if (url === '/api/v1/notifications/listings') { signal = init.signal; return new Promise(() => {}); }
    if (url === '/api/v1/notifications/messages') return reply({ messages: [], unread_badge_count: 0 });
    if (url === '/api/v1/role-requests') return reply({ request: null });
    if (url === '/api/v1/notification-reads') return reply({ notification_keys: [] });
    throw Error('unexpected request');
  } });
  assert.equal(signal.aborted, true);
  assert.ok(values.ruNotificationList.children.length > 0);
  assert.match(values.ruNotificationStatus.textContent, /Часть уведомлений/);
});

test('notification badge refreshes while visible, backs off and clears on logout', async () => {
  const { document, values } = fixture(), events = {};
  document.addEventListener = (name, callback) => { events[name] = callback; };
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const id = '33333333-3333-4333-8333-333333333333';
  let task, messages = [], offline = false, signedIn = true, unread = 0;
  const timers = { setTimeout(fn, delay) { task = { fn, delay }; return 1; }, clearTimeout() { task = null; } };
  await initializeNotifications({ document, timers, fetchImpl: async url => {
    if (offline) throw Error('offline');
    const body = url === '/api/v1/me' ? { profile: { id: owner, role: 'student' } }
      : url === '/api/v1/notifications/messages' ? { messages, unread_badge_count: unread } : url === '/api/v1/notification-reads' ? { notification_keys: [] }
      : url === '/api/v1/notifications/listings' ? { listings: [] } : url === '/api/v1/role-requests' ? { request: null } : {};
    return { status: signedIn ? 200 : 401, ok: signedIn, json: async () => body };
  } });
  const tick = async () => { const callback = task.fn; task = null; callback(); await new Promise(resolve => setImmediate(resolve)); };
  assert.equal(task.delay, 120000);
  document.hidden = true; events.visibilitychange(); assert.equal(task, null);
  document.hidden = false; events.visibilitychange();
  messages = [{ id, sender_id: peer, receiver_id: owner, body: 'Новое', is_read: false }];
  unread = 10;
  const oldBadge = Number(values.ruNotificationBadge.textContent);
  await tick();
  assert.equal(Number(values.ruNotificationBadge.textContent), oldBadge + 1);
  assert.equal(values.ruChatBadge.textContent, '9+');
  assert.equal(values.ruChatBadge.hidden, false);
  offline = true; await tick(); assert.equal(task.delay, 240000);
  offline = false; signedIn = false; await tick();
  assert.equal(values.ruNotificationBadge.hidden, true);
  assert.equal(values.ruChatBadge.hidden, true);
  assert.equal(values.ruNotificationList.children.length, 0);
  assert.equal(task, null);
});

test('Russian fallback notification center combines the signed-in inbox and release notices, then persists read state', async () => {
  const { document, values } = fixture();
  let opened;
  document.defaultView = { CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } } };
  document.dispatchEvent = event => { opened = event; };
  const now = Date.parse('2026-01-02T00:00:00Z');
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const peerId = '22222222-2222-4222-8222-222222222222';
  const messageId = '33333333-3333-4333-8333-333333333333';
  const calls = [];
  let savedKeys = [];
  const requestId = '55555555-5555-4555-8555-555555555555';
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url === '/api/v1/me') return { status: 200, ok: true, json: async () => ({ ok: true, profile: { id: ownerId, school_id: 'school-a', role: 'council_member' } }) };
    if (url === '/api/v1/notifications/messages') return { status: 200, ok: true, json: async () => ({ ok: true, messages: [
      { id: messageId, sender_id: peerId, receiver_id: ownerId, body: '<unsafe>', is_read: false, created_at: '2026-01-01T00:00:00Z' },
      { id: '44444444-4444-4444-8444-444444444444', sender_id: ownerId, receiver_id: peerId, body: 'Чужое', is_read: false },
    ] }) };
    if (url === '/api/v1/notifications/listings') return { status: 200, ok: true, json: async () => ({ ok: true, listings: [
      { id: 'listing-a', title: 'Новость школы', is_event: false, created_at: '2026-01-01T00:00:00Z' },
    ] }) };
    if (url === '/api/v1/role-requests') return { status: 200, ok: true, json: async () => ({ ok: true, request: null }) };
    if (url === '/api/v1/deletion-requests') return { status: 200, ok: true, json: async () => ({ ok: true, requests: [
      { request_id: requestId, status: 'rejected', review_note: 'Недостаточно сведений', reviewed_at: '2026-01-01T12:00:00Z' },
      { request_id: '66666666-6666-4666-8666-666666666666', status: 'pending', created_at: '2026-01-01T12:00:00Z' },
      { request_id: '77777777-7777-4777-8777-777777777777', status: 'approved', reviewed_at: '2025-12-01T12:00:00Z' },
    ] }) };
    if (url === '/api/v1/notification-reads' && options.method === 'POST') {
      const input = JSON.parse(options.body);
      if (input.lookup_keys) return { status: 200, ok: true, json: async () => ({ notification_keys: [] }) };
      savedKeys.push(...input.notification_keys);
      return { status: 200, ok: true, json: async () => ({ ok: true }) };
    }
    if (url === '/api/v1/notification-reads') return { status: 200, ok: true, json: async () => ({ ok: true, notification_keys: [] }) };
    if (url === '/api/v1/messages/read' && options.method === 'POST') return { status: 200, ok: true, json: async () => ({ ok: true, updated: 1 }) };
    throw new Error(`unexpected request ${url}`);
  };
  await initializeNotifications({ document, fetchImpl, now: () => now });
  assert.equal(values.ruNotificationBadge.hidden, false);
  assert.equal(values.ruNotificationBadge.textContent, '5');
  assert.equal(values.ruNotifications.hidden, true);
  await values.ruOpenNotifications.listeners.click();
  assert.equal(values.ruNotificationList.children.length, 5);
  assert.ok(calls.some(call => call.url === '/api/v1/notifications/listings'));
  assert.ok(calls.some(call => call.url === '/api/v1/deletion-requests'), 'council members load their private request history');
  assert.ok(!calls.some(call => call.url === '/api/v1/listings'));
  const messageItem = values.ruNotificationList.children.find(item => item.children[1]?.textContent === '<unsafe>');
  assert.ok(messageItem);
  assert.equal(messageItem.children[1].tagName, 'p');
  const openChat = messageItem.children.at(-1).children.find(item => item.textContent === 'Открыть чат');
  assert.ok(openChat); openChat.listeners.click();
  assert.equal(opened.type, 'famru:open-message');
  assert.equal(opened.detail.peerId, peerId);
  assert.equal(values.ruNotifications.hidden, true);
  assert.equal(calls.some(call => call.url === '/api/v1/messages/read'), false, 'opening does not mark messages read');
  assert.deepEqual(savedKeys, []);
  await values.ruNotificationMarkAll.listeners.click();
  assert.equal(JSON.parse(calls.find(call => call.url === '/api/v1/messages/read')?.options.body).expected_account_id, ownerId);
  assert.equal(JSON.parse(calls.find(call => call.url === '/api/v1/notification-reads'
    && call.options?.body && JSON.parse(call.options.body).notification_keys)?.options.body).expected_account_id, ownerId);
  assert.deepEqual(JSON.parse(calls.find(call => call.url === '/api/v1/messages/read')?.options.body).message_ids, [messageId]);
  assert.ok(savedKeys.includes(`message:${messageId}`));
  const deletionResult = values.ruNotificationList.children.find(item => item.children[0]?.textContent === 'Запрос Совета отклонён');
  assert.ok(deletionResult);
  assert.match(deletionResult.children[1].textContent, /Недостаточно сведений/);
  assert.equal(values.ruNotificationList.children.some(item => item.children[1]?.textContent.includes('66666666')), false,
    'pending requests do not create result notifications');
  assert.equal(values.ruNotificationList.children.some(item => item.children[1]?.textContent.includes('2025')), false,
    'stale request results are outside the notification window');
  assert.ok(savedKeys.some(key => key.startsWith('release:')));
});

test('clearing does not hide unread messages when marking them fails', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const id = '33333333-3333-4333-8333-333333333333';
  const writes = [];
  const fetchImpl = async (url, options = {}) => {
    const response = body => ({ ok: true, status: 200, json: async () => body });
    if (url === '/api/v1/me') return response({ ok: true, profile: { id: owner, role: 'student', school_id: 'school' } });
    if (url === '/api/v1/notifications/messages') return response({ ok: true, messages: [{ id, sender_id: peer, receiver_id: owner, body: 'Тест', is_read: false }] });
    if (url === '/api/v1/notification-reads' && options.method === 'POST' && JSON.parse(options.body).lookup_keys) return response({ notification_keys: [] });
    if (options.method === 'POST') { writes.push(url); return { ok: false, status: 503, json: async () => ({}) }; }
    if (url === '/api/v1/notification-reads') return response({ ok: true, notification_keys: [] });
    return response({ ok: true });
  };
  await initializeNotifications({ document, fetchImpl });
  await values.ruNotificationClear.listeners.click();
  assert.deepEqual(writes, ['/api/v1/messages/read']);
  assert.ok(values.ruNotificationList.children.some(item => item.children[1]?.textContent === 'Тест'));
  assert.match(values.ruNotificationStatus.textContent, /Не удалось сохранить/);
});

test('Russian fallback notification center prompts guests to sign in', async () => {
  const { document, values } = fixture();
  await initializeNotifications({ document, fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) }) });
  assert.equal(values.ruNotificationBadge.hidden, true);
  assert.match(values.ruNotificationStatus.textContent, /Войдите через Яндекс ID/);
});

test('older notification messages load without losing the first page', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const first = '33333333-3333-4333-8333-333333333333';
  const second = '44444444-4444-4444-8444-444444444444';
  const message = id => ({ id, sender_id: peer, receiver_id: owner, body: 'Тест', created_at: '2026-01-01T00:00:00Z' });
  await initializeNotifications({ document, fetchImpl: async url => {
    const body = url === '/api/v1/me' ? { profile: { id: owner, role: 'student' } }
      : url === '/api/v1/notifications/messages' ? { messages: [message(first)], has_more: true, next_cursor: 'cursor' }
      : url.includes('notifications/messages?before=') ? { messages: [message(second)], has_more: false }
      : url === '/api/v1/notification-reads' ? { notification_keys: [] } : {};
    return { ok: true, status: 200, json: async () => body };
  } });
  const button = values.ruNotifications.children.at(-1);
  assert.equal(button.hidden, false);
  await button.listeners.click();
  assert.equal(button.hidden, true);
  assert.equal(values.ruNotificationList.children.filter(node => node.className?.includes('ru-message-dialog')).length, 4);
});

test('partial notification failures are visible and recover on refresh', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  let listingAvailable = false;
  const fetchImpl = async url => {
    const response = (body, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => body });
    if (url === '/api/v1/me') return response({ profile: { id: owner, role: 'student' } });
    if (url === '/api/v1/notifications/messages') return response({ messages: [] });
    if (url === '/api/v1/notifications/listings') return listingAvailable ? response({ listings: [] }) : response({}, false);
    if (url === '/api/v1/role-requests') return response({ request: null });
    if (url === '/api/v1/notification-reads') return response({ notification_keys: [] });
    throw Error('unexpected request');
  };
  await initializeNotifications({ document, fetchImpl });
  assert.match(values.ruNotificationStatus.textContent, /Часть уведомлений временно недоступна/);
  listingAvailable = true;
  await values.ruNotificationRefresh.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(values.ruNotificationStatus.textContent, /Часть уведомлений/);
});

test('school administrators receive pending idea notices without unreviewed text', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const fetchImpl = async url => {
    const response = body => ({ ok: true, status: 200, json: async () => body });
    if (url === '/api/v1/me') return response({ profile: { id: owner, role: 'school_admin' } });
    if (url === '/api/v1/notifications/messages') return response({ messages: [] });
    if (url === '/api/v1/notifications/listings') return response({ listings: [] });
    if (url === '/api/v1/school/ideas') return response({ ideas: [
      { id: 'pending', ai_status: 'pending', text: 'Не показывать', created_at: '2026-01-01T00:00:00Z' },
      { id: 'approved', ai_status: 'approved', text: 'Проверенная идея', created_at: '2026-01-01T00:00:00Z' },
    ] });
    if (url === '/api/v1/event-registrations/review') return response({ applications: [] });
    if (url === '/api/v1/role-requests/review' || url === '/api/v1/deletion-requests/review') return response({ requests: [] });
    if (url === '/api/v1/notification-reads') return response({ notification_keys: [] });
    throw Error('unexpected request');
  };
  await initializeNotifications({ document, fetchImpl, now: () => Date.parse('2026-01-02T00:00:00Z') });
  const texts = values.ruNotificationList.children.map(item => item.children[1]?.textContent);
  assert.ok(texts.includes('Идея ожидает проверки безопасности.'));
  assert.ok(texts.includes('Проверенная идея'));
  assert.ok(!texts.includes('Не показывать'));
});

test('notification state lookup uses only visible keys and rejects unexpected results', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  let lookup;
  await initializeNotifications({ document, fetchImpl: async (url, options = {}) => {
    const response = body => ({ ok: true, status: 200, json: async () => body });
    if (url === '/api/v1/me') return response({ profile: { id: owner, role: 'student' } });
    if (url === '/api/v1/notifications/messages') return response({ messages: [] });
    if (url === '/api/v1/notifications/listings') return response({ listings: [] });
    if (url === '/api/v1/role-requests') return response({ request: null });
    if (url === '/api/v1/notification-reads') {
      lookup = JSON.parse(options.body).lookup_keys;
      return response({ notification_keys: ['another-account-key'] });
    }
    throw Error('unexpected request');
  } });
  assert.ok(lookup.length > 0 && lookup.length <= 100);
  assert.ok(lookup.every(key => typeof key === 'string'));
  assert.match(values.ruNotificationStatus.textContent, /Не удалось загрузить/);
});


test('older school listing notifications remain visible after loading the next page', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const date = new Date().toISOString();
  const first = { id: 'first', title: 'Первое', created_at: date };
  const second = { id: 'second', title: 'Второе', created_at: date };
  await initializeNotifications({ document, fetchImpl: async url => {
    const body = url === '/api/v1/me' ? { profile: { id: owner, role: 'student', school_id: 'school' } }
      : url === '/api/v1/notifications/messages' ? { messages: [] }
      : url === '/api/v1/notifications/listings' ? { listings: [first], has_more: true, next_cursor: 'cursor' }
      : url.includes('notifications/listings?before=') ? { listings: [second], has_more: false }
      : url === '/api/v1/notification-reads' ? { notification_keys: [] } : {};
    return { ok: true, status: 200, json: async () => body };
  } });
  const button = values.ruNotifications.children.find(node => node.textContent === 'Старые объявления');
  assert.equal(button.hidden, false);
  await button.listeners.click();
  assert.equal(button.hidden, true);
  assert.match(JSON.stringify(values.ruNotificationList.children), /Первое/);
  assert.match(JSON.stringify(values.ruNotificationList.children), /Второе/);
});

test('denied identity clears previously loaded notifications', async () => {
  const { document, values } = fixture();
  let denied = false;
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await initializeNotifications({ document, fetchImpl: async url => {
    if (url === '/api/v1/me') return denied
      ? { ok: false, status: 403, json: async () => ({}) }
      : reply({ profile: { id: '11111111-1111-4111-8111-111111111111', role: 'student' } });
    if (url === '/api/v1/notifications/messages') return reply({ messages: [], unread_badge_count: 0 });
    if (url === '/api/v1/notifications/listings') return reply({ listings: [] });
    if (url === '/api/v1/role-requests') return reply({ request: null });
    if (url === '/api/v1/notification-reads') return reply({ notification_keys: [] });
    throw Error('unexpected request');
  } });
  assert.ok(values.ruNotificationList.children.length > 0);
  denied = true;
  await values.ruOpenNotifications.listeners.click();
  assert.equal(values.ruNotificationList.children.length, 0);
  assert.equal(values.ruNotificationBadge.hidden, true);
  assert.match(values.ruNotificationStatus.textContent, /Войдите/);
});

test('a failed identity request clears previously displayed notifications', async () => {
  const { document, values } = fixture();
  let offline = false;
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await initializeNotifications({ document, fetchImpl: async url => {
    if (url === '/api/v1/me') {
      if (offline) throw Error('offline');
      return reply({ profile: { id: '11111111-1111-4111-8111-111111111111', role: 'student' } });
    }
    if (url === '/api/v1/notifications/messages') return reply({ messages: [], unread_badge_count: 0 });
    if (url === '/api/v1/notifications/listings') return reply({ listings: [] });
    if (url === '/api/v1/role-requests') return reply({ request: null });
    if (url === '/api/v1/notification-reads') return reply({ notification_keys: [] });
    throw Error('unexpected request');
  } });
  assert.ok(values.ruNotificationList.children.length > 0);
  offline = true;
  await values.ruOpenNotifications.listeners.click();
  assert.equal(values.ruNotificationList.children.length, 0);
  assert.equal(values.ruNotificationBadge.hidden, true);
  assert.match(values.ruNotificationStatus.textContent, /Не удалось загрузить уведомления/);
});
