import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeAccountWorkflow } from '../../web/account-workflow.js';

class Element {
  constructor(tagName = 'div') { this.tagName = tagName; this.children = []; this.listeners = {}; this.hidden = true; this.textContent = ''; this.disabled = false; }
  append(...items) { this.children.push(...items); }
  insertBefore(item, before) { const index = this.children.indexOf(before); this.children.splice(index < 0 ? this.children.length : index, 0, item); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  setAttribute(name, value) { this[name] = value; }
}

function fixture() {
  const elements = { ruAccountWorkflow: new Element('section') };
  return { elements, document: { getElementById: id => elements[id], createElement: tag => new Element(tag) } };
}

test('RU account deletion rejects an inexact confirmation without sending a delete request', async () => {
  const f = fixture(); const calls = [];
  f.document.defaultView = { confirm: () => true, prompt: () => 'удалить' };
  await initializeAccountWorkflow({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111' } }) };
    if (url === '/api/v1/me/suspension') return { ok: true, json: async () => ({ ok: true, suspended: false, suspension: null }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const button = f.elements.ruAccountWorkflow.children[3];
  await button.listeners.click();
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/me/suspension']);
  assert.match(f.elements.ruAccountWorkflow.children[2].textContent, /не совпала/);
});

test('RU account deletion sends the exact confirmation, then logs out and refreshes', async () => {
  const f = fixture(); const calls = []; let reloaded = false;
  f.document.defaultView = { confirm: () => true, prompt: () => 'УДАЛИТЬ МОЙ АККАУНТ' };
  const location = { reload() { reloaded = true; } };
  await initializeAccountWorkflow({ ...f, location, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111' } }) };
    if (url === '/api/v1/me/suspension') return { ok: true, json: async () => ({ ok: true, suspended: false, suspension: null }) };
    if (url === '/api/v1/me/account') return { ok: true, json: async () => ({ ok: true, deleted: true, removed_images: 1 }) };
    if (url === '/auth/yandex/logout') return { ok: true, json: async () => ({ ok: true }) };
    throw new Error(`unexpected route ${url}`);
  } });
  await f.elements.ruAccountWorkflow.children[3].listeners.click();
  assert.deepEqual(calls.map(call => call.url), ['/api/v1/me', '/api/v1/me/suspension', '/api/v1/me/account', '/auth/yandex/logout']);
  assert.equal(calls[2].init.method, 'DELETE');
  assert.deepEqual(JSON.parse(calls[2].init.body), { confirmation: 'УДАЛИТЬ МОЙ АККАУНТ', expected_account_id: '11111111-1111-4111-8111-111111111111' });
  assert.equal(reloaded, true);
  assert.equal(f.elements.ruAccountWorkflow.children[0].textContent, 'Аккаунт удалён');
});

test('a changed account disables deletion until the profile is reopened', async () => {
  const f = fixture(); let deletes = 0;
  f.document.defaultView = { confirm: () => true, prompt: () => 'УДАЛИТЬ МОЙ АККАУНТ' };
  await initializeAccountWorkflow({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111' } }) };
    if (url === '/api/v1/me/suspension') return { ok: true, json: async () => ({ ok: true }) };
    if (url === '/api/v1/me/account') { deletes++; return { ok: false, status: 409, json: async () => ({ error: 'account_changed' }) }; }
    throw Error('unexpected request');
  } });
  const button = f.elements.ruAccountWorkflow.children[3];
  await button.listeners.click(); await button.listeners.click();
  assert.equal(deletes, 1); assert.equal(button.disabled, true);
  assert.match(f.elements.ruAccountWorkflow.children[2].textContent, /Сеанс изменился/);
});

test('RU account deletion fails safely when the email step-up endpoint is unavailable', async () => {
  const f = fixture(); const calls = [];
  f.document.defaultView = { confirm: () => true, prompt: () => 'УДАЛИТЬ МОЙ АККАУНТ' };
  await initializeAccountWorkflow({ ...f, fetchImpl: async (url, init = {}) => {
    calls.push({ url, init });
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111' } }) };
    if (url === '/api/v1/me/suspension') return { ok: true, json: async () => ({ ok: true, suspended: false, suspension: null }) };
    if (url === '/api/v1/me/account') return { ok: false, json: async () => ({ ok: false, error: 'fresh_authentication_required' }) };
    if (url === '/api/v1/me/step-up/email') return { ok: false, json: async () => ({ ok: false, error: 'step_up_unavailable' }) };
    throw new Error(`unexpected route ${url}`);
  } });
  await f.elements.ruAccountWorkflow.children[3].listeners.click();
  assert.match(f.elements.ruAccountWorkflow.children[2].textContent, /Не удалось подтвердить действие по почте/);
  assert.equal(calls.some(call => call.url === '/auth/yandex/logout'), false);
});

test('RU account deletion explains the email step-up requirement before a user attempts deletion', async () => {
  const f = fixture();
  await initializeAccountWorkflow({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111' } }) };
    if (url === '/api/v1/me/suspension') return { ok: true, json: async () => ({ ok: true, suspended: false, suspension: null }) };
    throw new Error(`unexpected route ${url}`);
  } });
  assert.match(f.elements.ruAccountWorkflow.children[2].textContent, /подтвердить доступ к почте Яндекс ID одноразовым кодом/);
  assert.match(f.elements.ruAccountWorkflow.children[2].textContent, /не заменяет парольную аутентификацию/);
});

test('RU account page shows a safe notice for the users active suspension', async () => {
  const f = fixture();
  await initializeAccountWorkflow({ ...f, fetchImpl: async url => {
    if (url === '/api/v1/me') return { ok: true, json: async () => ({ ok: true, profile: { id: '11111111-1111-4111-8111-111111111111' } }) };
    if (url === '/api/v1/me/suspension') return { ok: true, json: async () => ({ ok: true, suspended: true, suspension: {
      reason: 'Повторные нарушения школьных правил', expires_at: '2030-01-02T03:04:00Z',
    } }) };
    throw new Error(`unexpected route ${url}`);
  } });
  const notice = f.elements.ruAccountWorkflow.children[2];
  assert.match(notice.textContent, /действует временное ограничение/);
  assert.match(notice.textContent, /Повторные нарушения школьных правил/);
  assert.match(notice.textContent, /Для удаления потребуется одноразовый код на почту Яндекс ID/);
  assert.equal(notice.role, 'status');
  assert.equal(f.elements.ruAccountWorkflow.children[4].textContent, 'Удалить мой аккаунт');
});
