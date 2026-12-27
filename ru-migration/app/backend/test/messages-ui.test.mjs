import test from 'node:test';
import assert from 'node:assert/strict';
function assertSubmission(actual, expected) {
  const { submission_id, ...content } = actual;
  assert.match(submission_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(content, expected);
}

import { initializeMessages } from '../../web/messages.js';

class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.textContent = ''; this.value = ''; this.hidden = false; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  setAttribute(name, value) { this.attributes[name] = value; }
  querySelector(selector) { return selector === 'button[type="submit"]' ? this.submitButton : null; }
}

function fixture() {
  const values = Object.fromEntries(['ruOpenMessages', 'ruMessages', 'ruMessagesStatus', 'ruMessageList', 'ruMessageForm', 'ruMessagesBack']
    .map(id => [id, new FakeNode(id)]));
  values.ruMessages.hidden = true;
  values.ruMessageForm.hidden = true;
  values.ruMessagesBack.hidden = true;
  values.ruMessageForm.elements = { namedItem: name => name === 'body' ? (values.body ??= new FakeNode('input')) : null };
  values.ruMessageForm.submitButton = new FakeNode('button');
  return { document: { getElementById: id => values[id] || null, createElement: tag => new FakeNode(tag) }, values };
}

test('a stalled send releases the form and retries with the same submission ID', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const row = { id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
    receiver_id: owner, body: 'Диалог', is_read: true };
  const submissions = [];
  let aborted = false;
  const response = body => ({ status: 200, ok: true, json: async () => body });
  await initializeMessages({ document, requestTimeoutMs: 20, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') {
      submissions.push(JSON.parse(options.body));
      if (submissions.length === 1) {
        options.signal.addEventListener('abort', () => { aborted = true; });
        return new Promise(() => {});
      }
      return response({ ok: true, status: 'pending' });
    }
    return response(url === '/api/v1/me' ? { profile: { id: owner } } : { messages: [row], has_more: false });
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const input = values.ruMessageForm.elements.namedItem('body');
  input.value = 'Проверка';
  await values.ruMessageForm.listeners.submit({ preventDefault() {} });
  assert.equal(aborted, true);
  assert.equal(values.ruMessageForm.submitButton.disabled, false);
  assert.match(values.ruMessagesStatus.textContent, /Нет подтверждения/);
  const retry = values.ruMessageForm.children.find(node => node.textContent === 'Повторить предыдущую отправку');
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(submissions.length, 2);
  assert.equal(submissions[0].submission_id, submissions[1].submission_id);
});

test('back navigation hides private messages until the session is verified', async () => {
  const { document, values } = fixture(), events = {};
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  let session = owner, release;
  document.defaultView = { addEventListener(name, fn) { events[name] = fn; } };
  await initializeMessages({ document, fetchImpl: async url => {
    if (url === '/api/v1/me' && release === null) return new Promise(resolve => {
      release = () => resolve({ ok: true, json: async () => ({ profile: { id: session } }) });
    });
    return { ok: true, json: async () => url === '/api/v1/me' ? { profile: { id: session } }
      : { messages: [{ id: '33333333-3333-4333-8333-333333333333', sender_id: peer, receiver_id: owner,
        body: 'Личное сообщение', is_read: true }], has_more: false } };
  } });
  await values.ruOpenMessages.listeners.click();
  assert.ok(values.ruMessageList.children.length);
  events.pagehide();
  assert.equal(values.ruMessages.hidden, true);
  assert.equal(values.ruMessageList.children.length, 0, 'private DOM is removed before caching');
  release = null;
  const restoring = events.pageshow();
  assert.equal(values.ruMessages.hidden, true);
  release(); await restoring;
  assert.equal(values.ruMessages.hidden, false, 'confirmed same session restores the panel');
  assert.ok(values.ruMessageList.children.length, 'inbox is fetched again after verification');
  events.pagehide();
  release = null;
  const changed = events.pageshow();
  session = '44444444-4444-4444-8444-444444444444';
  release(); await changed;
  assert.equal(values.ruMessages.hidden, true);
  assert.equal(values.ruMessageList.children.length, 0);
});

test('a verified session restores its conversation draft after back navigation', async () => {
  const { document, values } = fixture(), events = {};
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  document.defaultView = { addEventListener(name, fn) { events[name] = fn; } };
  await initializeMessages({ document, fetchImpl: async url => ({ ok: true, json: async () =>
    url === '/api/v1/me' ? { profile: { id: owner } } : {
      messages: [{ id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
        receiver_id: owner, body: 'Личное сообщение', is_read: true }], has_more: false,
    } }) });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  values.body = { value: 'Черновик' };
  events.pagehide();
  assert.equal(values.body.value, '');
  await events.pageshow();
  assert.equal(values.ruMessages.hidden, false);
  assert.equal(values.body.value, 'Черновик');
});

test('closed panels also remove private DOM and input before caching', async () => {
  const { document, values } = fixture(), events = {};
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  document.defaultView = { addEventListener(name, fn) { events[name] = fn; } };
  await initializeMessages({ document, fetchImpl: async url => ({ ok: true, json: async () =>
    url === '/api/v1/me' ? { profile: { id: owner } } : {
      messages: [{ id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
        receiver_id: owner, body: 'Личное сообщение', is_read: true }], has_more: false,
    } }) });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  values.body = { value: 'Личный черновик' };
  values.ruMessages.hidden = true;
  events.pagehide();
  assert.equal(values.ruMessageList.children.length, 0);
  assert.equal(values.body.value, '');
  await events.pageshow();
  assert.equal(values.ruMessages.hidden, true, 'closed panels stay closed');
});

test('open conversations receive new messages, pause while hidden and clear on session change', async () => {
  const { document, values } = fixture();
  const events = {}, scheduled = new Map();
  let serial = 0, owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const first = { id: '33333333-3333-4333-8333-333333333331', sender_id: peer, receiver_id: owner,
    body: 'Первое', is_read: true, created_at: '2026-01-01T00:00:00Z' };
  const second = { ...first, id: '33333333-3333-4333-8333-333333333332', body: 'Новое', created_at: '2026-01-02T00:00:00Z' };
  let rows = [first], calls = [];
  document.addEventListener = (name, fn) => { events[name] = fn; };
  const timers = { setTimeout(fn, delay) { const id = ++serial; scheduled.set(id, { fn, delay }); return id; },
    clearTimeout(id) { scheduled.delete(id); } };
  const tick = async () => {
    const [id, task] = scheduled.entries().next().value;
    scheduled.delete(id); task.fn();
    await new Promise(resolve => setImmediate(resolve));
  };
  await initializeMessages({ document, timers, fetchImpl: async url => {
    calls.push(url);
    const result = url === '/api/v1/me' ? { profile: { id: owner } }
      : { messages: [...rows].reverse(), has_more: false, next_cursor: null };
    return { status: 200, ok: true, json: async () => result };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(scheduled.size, 1);
  assert.equal([...scheduled.values()][0].delay, 30000);
  document.hidden = true; events.visibilitychange();
  assert.equal(scheduled.size, 0);
  document.hidden = false; events.visibilitychange();
  rows = [first, second];
  await tick();
  assert.deepEqual(values.ruMessageList.children.map(item => item.textContent), ['Первое', 'Новое']);
  values.body = { value: 'Черновик' };
  owner = '44444444-4444-4444-8444-444444444444';
  const before = calls.length;
  await tick();
  assert.deepEqual(calls.slice(before), ['/api/v1/me']);
  assert.equal(values.ruMessageList.children.length, 0);
  assert.equal(values.body.value, '');
  assert.equal(scheduled.size, 0);
});

test('inbox updates new dialogs and backs off after a failed refresh', async () => {
  const { document, values } = fixture();
  document.addEventListener = () => {};
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const other = '44444444-4444-4444-8444-444444444444';
  const first = { id: '33333333-3333-4333-8333-333333333331', sender_id: peer, receiver_id: owner, body: 'Первый', is_read: true };
  const second = { ...first, id: '33333333-3333-4333-8333-333333333332', sender_id: other, body: 'Другой диалог' };
  let rows = [first], fail = false, task;
  const timers = { setTimeout(fn, delay) { task = { fn, delay }; return 1; }, clearTimeout() { task = null; } };
  await initializeMessages({ document, timers, fetchImpl: async url => {
    if (fail) throw Error('offline');
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: owner } } : { messages: rows, has_more: false } };
  } });
  const tick = async () => { const callback = task.fn; callback(); await new Promise(resolve => setImmediate(resolve)); };
  await values.ruOpenMessages.listeners.click();
  rows = [second, first];
  await tick();
  assert.deepEqual(values.ruMessageList.children.map(item => item.textContent), ['Диалог · Другой диалог', 'Диалог · Первый']);
  fail = true;
  await tick();
  assert.equal(task.delay, 60000);
  fail = false;
  await tick();
  assert.equal(task.delay, 30000);
});

test('a conversation with a polling gap reloads from the new cursor', async () => {
  const { document, values } = fixture();
  document.addEventListener = () => {};
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const row = (n, body) => ({ id: '33333333-3333-4333-8333-33333333333' + n,
    sender_id: peer, receiver_id: owner, body, is_read: true });
  const old = row(1, 'Старое'), middle = row(2, 'Промежуточное'), latest = row(3, 'Новое');
  let task, updated = false;
  const timers = { setTimeout(fn) { task = fn; return 1; }, clearTimeout() { task = null; } };
  await initializeMessages({ document, timers, fetchImpl: async url => {
    let result;
    if (url === '/api/v1/me') result = { profile: { id: owner } };
    else if (url === '/api/v1/messages') result = { messages: [old], has_more: true };
    else if (url.includes('before=')) result = { messages: [middle, old], has_more: false };
    else result = { messages: [updated ? latest : old], has_more: true, next_cursor: updated ? 'new-cursor' : 'old-cursor' };
    return { status: 200, ok: true, json: async () => result };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  updated = true;
  task(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(values.ruMessageList.children.map(x => x.textContent), ['Более ранние сообщения', 'Новое']);
  await values.ruMessageList.children[0].listeners.click();
  assert.deepEqual(values.ruMessageList.children.map(x => x.textContent), ['Старое', 'Промежуточное', 'Новое']);
});

test('Russian fallback opens the authenticated inbox and marks only the recipient message read', async () => {
  const { document, values } = fixture();
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const peerId = '22222222-2222-4222-8222-222222222222';
  const messageId = '33333333-3333-4333-8333-333333333333';
  const calls = [];
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url === '/api/v1/me') return { status: 200, ok: true, json: async () => ({ ok: true, profile: { id: ownerId } }) };
    if (url === '/api/v1/messages') return { status: 200, ok: true, json: async () => ({ ok: true, messages: [
      { id: messageId, sender_id: peerId, receiver_id: ownerId, body: 'Проверка диалога', is_read: false, created_at: '2026-01-01T00:00:00Z' },
    ] }) };
    if (url === `/api/v1/messages/${messageId}/read`) return { status: 200, ok: true, json: async () => ({ ok: true }) };
    throw new Error(`unexpected request ${url}`);
  } });

  assert.equal(values.ruMessages.hidden, true, 'inbox remains closed until the user opens it');
  await values.ruOpenMessages.listeners.click();
  assert.equal(values.ruMessages.hidden, false);
  assert.equal(values.ruOpenMessages.attributes['aria-expanded'], 'true');
  assert.equal(values.ruMessageList.children[0].textContent, 'Диалог · Проверка диалога · новое');
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(values.ruMessagesBack.hidden, false);
  assert.equal(values.ruMessageList.children[0].textContent, 'Проверка диалога');
  assert.equal(values.ruMessageForm.hidden, false);
  assert.equal(calls[0].url, '/api/v1/me');
  assert.equal(calls[1].url, '/api/v1/messages');
  assert.equal(calls.some(call => call.url === `/api/v1/messages/${messageId}/read`), true);
});

test('Russian fallback offers Yandex sign-in for a guest who opens messages', async () => {
  const { document, values } = fixture();
  await initializeMessages({ document, location: { assign() {} }, fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) }) });
  await values.ruOpenMessages.listeners.click();
  assert.equal(values.ruMessagesStatus.textContent, 'Войдите через Яндекс ID, чтобы читать сообщения.');
  assert.equal(values.ruMessageList.children[0].href, '/auth/yandex/start');
  assert.equal(values.ruMessageList.children[0].textContent, 'Войти через Яндекс ID');
});

test('one-sided legacy messages stay in separate read-only archive cards',async()=>{
  const {document,values}=fixture(),ownerId='11111111-1111-4111-8111-111111111111';
  const first='33333333-3333-4333-8333-333333333331',second='33333333-3333-4333-8333-333333333332',calls=[];
  await initializeMessages({document,fetchImpl:async(url,options={})=>{
    calls.push({url,options});
    if(url==='/api/v1/me')return{status:200,ok:true,json:async()=>({ok:true,profile:{id:ownerId}})};
    if(url==='/api/v1/messages')return{status:200,ok:true,json:async()=>({ok:true,messages:[
      {id:first,sender_id:null,receiver_id:ownerId,body:'Архивное сообщение один',is_read:false,created_at:'2026-01-01T00:00:00Z'},
      {id:second,sender_id:null,receiver_id:ownerId,body:'Архивное сообщение два',is_read:true,created_at:'2026-01-02T00:00:00Z'},
      {id:'33333333-3333-4333-8333-333333333333',sender_id:null,receiver_id:null,body:'Полностью осиротевшее',is_read:true},
    ]})};
    return{status:200,ok:true,json:async()=>({ok:true})};
  }});
  await values.ruOpenMessages.listeners.click();
  assert.equal(values.ruMessageList.children.length,2,'each deleted sender is shown as its own archive card');
  assert.match(values.ruMessageList.children[0].textContent,/Архив · аккаунт удалён/);
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(values.ruMessageForm.hidden,true,'reply is disabled for an archived message');
  assert.equal(values.ruMessageList.children[1].textContent,'Архивное сообщение один');
  assert.equal(calls.some(call=>call.url===`/api/v1/messages/${first}/read`),true);
});

test('message awaiting school review is not presented as delivered to its recipient', async () => {
  const { document, values } = fixture();
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const peerId = '22222222-2222-4222-8222-222222222222';
  const messageId = '33333333-3333-4333-8333-333333333333';
  const calls = [];
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (url === '/api/v1/me') return { status: 200, ok: true, json: async () => ({ ok: true, profile: { id: ownerId } }) };
    if (url === '/api/v1/messages' && options.method === 'POST') return { status: 201, ok: true, json: async () => ({ ok: true, status: 'pending', id: 'pending-id' }) };
    if (url === '/api/v1/messages') return { status: 200, ok: true, json: async () => ({ ok: true, messages: [
      { id: messageId, sender_id: ownerId, receiver_id: peerId, body: 'Старый диалог', is_read: true, created_at: '2026-01-01T00:00:00Z' },
    ] }) };
    return { status: 200, ok: true, json: async () => ({ ok: true }) };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  values.ruMessageForm.elements.namedItem('body').value = 'Новое сообщение для проверки';
  await values.ruMessageForm.listeners.submit({ preventDefault() {} });
  const sent = calls.find(call => call.options.method === 'POST');
  assertSubmission(JSON.parse(sent.options.body), { receiver_id: peerId, body: 'Новое сообщение для проверки' });
  assert.match(values.ruMessagesStatus.textContent, /передано администратору школы на проверку/);
  assert.match(values.ruMessagesStatus.textContent, /Получатель увидит его после одобрения/);
});

test('a late send cannot erase or send a draft in another conversation', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const first = '22222222-2222-4222-8222-222222222222';
  const second = '44444444-4444-4444-8444-444444444444';
  const rows = [first, second].map((peer, i) => ({
    id: '33333333-3333-4333-8333-33333333333' + i,
    sender_id: peer, receiver_id: owner, body: 'Диалог ' + i, is_read: true,
  }));
  let finishSend, sent;
  const response = body => ({ status: 200, ok: true, json: async () => body });
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') {
      sent = JSON.parse(options.body);
      return new Promise(resolve => { finishSend = () => resolve(response({ ok: true, status: 'pending' })); });
    }
    return response(url === '/api/v1/me' ? { profile: { id: owner } } : { messages: rows, has_more: false });
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const input = values.ruMessageForm.elements.namedItem('body');
  input.value = 'Первый текст';
  const sending = values.ruMessageForm.listeners.submit({ preventDefault() {} });
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[1].listeners.click();
  assert.equal(input.value, '');
  input.value = 'Черновик второго диалога';
  const secondStatus = values.ruMessagesStatus.textContent;
  finishSend();
  await sending;
  assertSubmission(sent, { receiver_id: first, body: 'Первый текст' });
  assert.equal(input.value, 'Черновик второго диалога');
  assert.equal(values.ruMessagesStatus.textContent, secondStatus);
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(input.value, '', 'the successfully sent draft is not restored');
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[1].listeners.click();
  assert.equal(input.value, 'Черновик второго диалога');
});

test('unsent drafts stay with their own dialog and disappear when the session changes', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const first = '22222222-2222-4222-8222-222222222222';
  const second = '44444444-4444-4444-8444-444444444444';
  let user = owner;
  const rows = [first, second].map((peer, i) => ({
    id: '33333333-3333-4333-8333-33333333333' + i,
    sender_id: peer, receiver_id: owner, body: 'Диалог ' + i, is_read: true,
  }));
  await initializeMessages({ document, fetchImpl: async url => ({
    status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: user } } : { messages: rows, has_more: false },
  }) });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const input = values.ruMessageForm.elements.namedItem('body');
  input.value = 'Черновик первого диалога';
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[1].listeners.click();
  assert.equal(input.value, '');
  input.value = 'Черновик второго диалога';
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(input.value, 'Черновик первого диалога');
  user = '55555555-5555-4555-8555-555555555555';
  await values.ruOpenMessages.listeners.click();
  assert.equal(input.value, '');
  user = owner;
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[1].listeners.click();
  assert.equal(input.value, '');
});

test('editing a draft during submission preserves the new text', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const row = { id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
    receiver_id: owner, body: 'Диалог', is_read: true };
  let finishSend;
  const response = body => ({ status: 200, ok: true, json: async () => body });
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') return new Promise(resolve => { finishSend = () => resolve(response({ ok: true })); });
    return response(url === '/api/v1/me' ? { profile: { id: owner } } : { messages: [row], has_more: false });
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const input = values.ruMessageForm.elements.namedItem('body');
  input.value = 'Отправляемый текст';
  const sending = values.ruMessageForm.listeners.submit({ preventDefault() {} });
  input.value = 'Новый черновик';
  finishSend();
  await sending;
  assert.equal(input.value, 'Новый черновик');
});

test('a stale profile response cannot replace the newer inbox session', async () => {
  const { document, values } = fixture();
  const oldUser = '11111111-1111-4111-8111-111111111111';
  const newUser = '44444444-4444-4444-8444-444444444444';
  const peer = '22222222-2222-4222-8222-222222222222';
  let releaseOld, profiles = 0;
  const response = body => ({ status: 200, ok: true, json: async () => body });
  await initializeMessages({ document, fetchImpl: async url => {
    if (url === '/api/v1/me') {
      if (++profiles === 1) return new Promise(resolve => { releaseOld = () => resolve(response({ profile: { id: oldUser } })); });
      return response({ profile: { id: newUser } });
    }
    return response({ messages: [{ id: '33333333-3333-4333-8333-333333333333',
      sender_id: peer, receiver_id: newUser, body: 'Новый сеанс', is_read: true }], has_more: false });
  } });
  const oldRequest = values.ruOpenMessages.listeners.click();
  await values.ruOpenMessages.listeners.click();
  releaseOld();
  await oldRequest;
  assert.match(values.ruMessageList.children[0].textContent, /Новый сеанс/);
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(values.ruMessageList.children[0].textContent, 'Новый сеанс');
});

test('older conversations and messages can be loaded without mixing peers', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111', peer = '22222222-2222-4222-8222-222222222222';
  const other = '44444444-4444-4444-8444-444444444444';
  const cursor = '1767225600000000.33333333-3333-4333-8333-000000000002';
  const message = (n, sender, body) => ({ id: '33333333-3333-4333-8333-' + String(n).padStart(12, '0'),
    sender_id: sender, receiver_id: owner, body, is_read: true, created_at: '2026-01-01T00:00:00Z' });
  const calls = [];
  await initializeMessages({ document, fetchImpl: async url => {
    calls.push(url);
    const data = url === '/api/v1/me' ? { profile: { id: owner } }
      : url === '/api/v1/messages' ? { messages: [message(2, peer, 'Новое')], has_more: true, next_cursor: cursor }
      : url.includes('peer=' + peer) && url.endsWith('page=0') ? { messages: [message(2, peer, 'Новое')], has_more: true, next_cursor: cursor }
      : url.includes('peer=' + peer) && url.includes('before=' + cursor) ? { messages: [message(1, peer, 'Старое'), message(3, other, 'Чужое')], has_more: false }
      : url.includes('before=' + cursor) ? { messages: [message(4, other, 'Другой диалог')], has_more: false } : {};
    return { ok: true, status: 200, json: async () => data };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(values.ruMessageList.children[0].textContent, 'Более ранние сообщения');
  await values.ruMessageList.children[0].listeners.click();
  assert.deepEqual(values.ruMessageList.children.map(node => node.textContent), ['Старое', 'Новое']);
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children.at(-1).listeners.click();
  assert.equal(values.ruMessageList.children.length, 2);
  assert.ok(calls.includes('/api/v1/messages?before=' + cursor));
  assert.ok(calls.includes('/api/v1/messages?peer=' + peer + '&listing=none&before=' + cursor));
});

test('notification opens the authenticated conversation even outside the inbox page', async () => {
  const { document, values } = fixture(), events = {};
  document.addEventListener = (name, fn) => { events[name] = fn; };
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const calls = [];
  await initializeMessages({ document, timers: { setTimeout: () => 1, clearTimeout: () => {} }, fetchImpl: async url => {
    calls.push(url);
    const body = url === '/api/v1/me' ? { profile: { id: owner } }
      : url === '/api/v1/messages' ? { messages: [], has_more: true }
      : { messages: [{ id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
        receiver_id: owner, body: 'Из уведомления', is_read: true }], has_more: false };
    return { status: 200, ok: true, json: async () => body };
  } });
  await events['famru:open-message']({ detail: { peerId: '../invalid' } });
  assert.equal(calls.length, 0);
  await events['famru:open-message']({ detail: { peerId: peer } });
  assert.equal(values.ruMessages.hidden, false);
  assert.ok(calls.some(url => url.includes('peer=' + peer)));
  assert.equal(values.ruMessageList.children[0].textContent, 'Из уведомления');
});

test('dialogs with the same person stay separate by listing, including drafts and replies', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111', peer = '22222222-2222-4222-8222-222222222222';
  const first = '55555555-5555-4555-8555-555555555555', second = '66666666-6666-4666-8666-666666666666';
  const rows = [first, second].map((listing_id, i) => ({
    id: '33333333-3333-4333-8333-00000000000' + i, sender_id: peer, receiver_id: owner,
    listing_id, body: 'Объявление ' + i, is_read: true,
  }));
  let sent;
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') sent = JSON.parse(options.body);
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: owner } } : { ok: true, status: 'pending', messages: rows, has_more: false } };
  } });
  await values.ruOpenMessages.listeners.click();
  assert.equal(values.ruMessageList.children.length, 2);
  await values.ruMessageList.children[0].listeners.click();
  assert.deepEqual(values.ruMessageList.children.map(n => n.textContent), ['Объявление 0']);
  const input = values.ruMessageForm.elements.namedItem('body'); input.value = 'Черновик первого';
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[1].listeners.click();
  assert.equal(input.value, '');
  assert.deepEqual(values.ruMessageList.children.map(n => n.textContent), ['Объявление 1']);
  input.value = 'Ответ второму';
  await values.ruMessageForm.listeners.submit({ preventDefault() {} });
  assertSubmission(sent, { receiver_id: peer, body: 'Ответ второму', listing_id: second });
  values.ruMessagesBack.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  assert.equal(input.value, 'Черновик первого');
});

test('pending messages are private, paginated and cleared when the session changes', async () => {
  const { document, values } = fixture();
  values.ruPendingMessages = new FakeNode('button');
  const owner = '11111111-1111-4111-8111-111111111111', peer = '22222222-2222-4222-8222-222222222222';
  const cursor = '1767225600000000.33333333-3333-4333-8333-333333333333';
  let session = owner;
  await initializeMessages({ document, fetchImpl: async url => {
    const body = url === '/api/v1/me' ? { profile: { id: session } }
      : url.startsWith('/api/v1/messages/pending') ? { owner_id: session, has_more: !url.includes('before='),
        next_cursor: cursor, messages: [{ id: '33333333-3333-4333-8333-333333333333',
          sender_id: owner, receiver_id: peer, listing_id: '', body: 'Личное' }] }
      : { messages: [], has_more: false };
    return { status: 200, ok: true, json: async () => body };
  } });
  await values.ruPendingMessages.listeners.click();
  const card = values.ruMessageList.children[0];
  assert.match(card.children[0].textContent, /Личное/);
  const more = values.ruMessageList.children[1];
  session = peer;
  more.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(values.ruMessageList.children.length, 0);
  assert.match(values.ruMessagesStatus.textContent, /Сеанс изменился/);
});

test('a lost send response retries the same message ID', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const posts = [];
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) throw Error('lost response');
      return { status: 201, ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { ok: true, profile: { id: owner } }
      : { ok: true, messages: [{ id: '33333333-3333-4333-8333-333333333333',
        sender_id: peer, receiver_id: owner, body: 'Диалог', is_read: true }] } };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const input = values.ruMessageForm.elements.namedItem('body');
  input.value = 'Тестовое сообщение';
  await values.ruMessageForm.listeners.submit({ preventDefault() {} });
  assert.match(values.ruMessagesStatus.textContent, /Нет подтверждения/);
  await values.ruMessageForm.listeners.submit({ preventDefault() {} });
  assert.equal(posts.length, 2);
  assertSubmission(posts[0], { receiver_id: peer, body: 'Тестовое сообщение' });
  assert.deepEqual(posts[0], posts[1]);
});

test('retrying an uncertain message preserves a newly edited draft', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const posts = [];
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) throw Error('lost response');
      return { status: 201, ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: owner } }
      : { messages: [{ id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
        receiver_id: owner, body: 'Диалог', is_read: true }], has_more: false } };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const form = values.ruMessageForm, input = form.elements.namedItem('body'), retry = form.children[0];
  input.value = 'Первый текст';
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(retry.hidden, false);
  input.value = 'Новый черновик';
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(posts.length, 1);
  retry.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts[0], posts[1]);
  assert.equal(input.value, 'Новый черновик');
  assert.equal(retry.hidden, true);
});

test('a rate-limited retry after a lost response keeps the original submission ID', async () => {
  const { document, values } = fixture();
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const posts = [];
  await initializeMessages({ document, fetchImpl: async (url, options = {}) => {
    if (options.method === 'POST') {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) throw Error('lost response');
      if (posts.length === 2) return { status: 429, ok: false, json: async () => ({ code: 'rate_limited' }) };
      return { status: 201, ok: true, json: async () => ({ ok: true, status: 'pending' }) };
    }
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: owner } }
      : { messages: [{ id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
          receiver_id: owner, body: 'Диалог', is_read: true }], has_more: false } };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  const form = values.ruMessageForm, input = form.elements.namedItem('body'), retry = form.children[0];
  input.value = 'Первый текст';
  await form.listeners.submit({ preventDefault() {} });
  retry.listeners.click(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(retry.hidden, false);
  retry.listeners.click(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(posts[0], posts[1]);
  assert.deepEqual(posts[0], posts[2]);
  assert.equal(retry.hidden, true);
});

test('denied identity during polling clears private messages and drafts', async () => {
  const { document, values } = fixture();
  document.addEventListener = () => {};
  let task, denied = false;
  const timers = { setTimeout(fn) { task = fn; return 1; }, clearTimeout() { task = null; } };
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const row = { id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
    receiver_id: owner, body: 'Личное сообщение', is_read: true };
  await initializeMessages({ document, timers, fetchImpl: async url => {
    if (denied && url === '/api/v1/me') return { status: 403, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: owner } } : { messages: [row], has_more: false } };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  values.ruMessageForm.elements.namedItem('body').value = 'Черновик';
  denied = true;
  const poll = task; task = null; poll();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(values.ruMessageList.children.length, 0);
  assert.equal(values.ruMessageForm.elements.namedItem('body').value, '');
  assert.equal(task, null);
});

test('message access denied after a successful identity check clears the conversation', async () => {
  const { document, values } = fixture();
  document.addEventListener = () => {};
  let task, denied = false;
  const timers = { setTimeout(fn) { task = fn; return 1; }, clearTimeout() { task = null; } };
  const owner = '11111111-1111-4111-8111-111111111111';
  const peer = '22222222-2222-4222-8222-222222222222';
  const row = { id: '33333333-3333-4333-8333-333333333333', sender_id: peer,
    receiver_id: owner, body: 'Личное сообщение', is_read: true };
  await initializeMessages({ document, timers, fetchImpl: async url => {
    if (denied && url !== '/api/v1/me') return { status: 403, ok: false, json: async () => ({}) };
    return { status: 200, ok: true, json: async () => url === '/api/v1/me'
      ? { profile: { id: owner } } : { messages: [row], has_more: false } };
  } });
  await values.ruOpenMessages.listeners.click();
  await values.ruMessageList.children[0].listeners.click();
  values.ruMessageForm.elements.namedItem('body').value = 'Черновик';
  denied = true;
  const poll = task; task = null; poll();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(values.ruMessageList.children.length, 0);
  assert.equal(values.ruMessageForm.elements.namedItem('body').value, '');
  assert.equal(task, null);
});
