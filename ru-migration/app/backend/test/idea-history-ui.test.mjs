import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeIdeaHistory } from '../../web/idea-history.js';

class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.hidden = false; this.textContent = ''; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
}
function fixture() {
  const root = new Element('section');
  const document = { getElementById: id => id === 'ruIdeaHistory' ? root : null, createElement: tag => new Element(tag) };
  return { root, document };
}

test('private idea history is cleared on pagehide and reloaded on return', async () => {
  const f = fixture(), events = {};
  let release, reads = 0;
  f.document.defaultView = { addEventListener: (name, fn) => { events[name] = fn; } };
  const pending = initializeIdeaHistory({ ...f, fetchImpl: async () => {
    if (++reads === 1) return new Promise(resolve => { release = resolve; });
    return { ok: true, json: async () => ({ ok: true, ideas: [] }) };
  } });
  events.pagehide();
  release({ ok: true, json: async () => ({ ok: true, ideas: [{ id: '11111111-1111-4111-8111-111111111111', text: 'Private' }] }) });
  await pending;
  assert.equal(f.root.hidden, true);
  assert.equal(f.root.children[3].children.length, 0);
  events.pageshow(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(f.root.hidden, false);
});

test('idea history renders only bounded own API fields as text and private image routes', async () => {
  const f = fixture();
  await initializeIdeaHistory({ ...f, fetchImpl: async (url, options) => {
    assert.equal(url, '/api/v1/me/ideas');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.cache, 'no-store');
    return { ok: true, status: 200, json: async () => ({ ok: true, ideas: [{
      id: '11111111-1111-4111-8111-111111111111', text: '<script>нет</script>', admin_status: 'in_progress',
      ai_status: 'approved', image_status: 'pending', image_count: 1, created_at: '2026-11-20T12:00:00Z',
    }] }) };
  } });
  assert.equal(f.root.hidden, false);
  const card = f.root.children[3].children[0];
  assert.equal(card.children[0].textContent, '<script>нет</script>');
  assert.equal(card.children[0].children.length, 0);
  assert.equal(card.children[1].textContent, 'В работе');
  assert.equal(card.children[2].children[0].src, '/api/v1/ideas/11111111-1111-4111-8111-111111111111/images/0');
});

test('idea history stays hidden for guests and displays no ideas when the list is empty', async () => {
  const guest = fixture();
  await initializeIdeaHistory({ ...guest, fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
  assert.equal(guest.root.hidden, true);
  const empty = fixture();
  await initializeIdeaHistory({ ...empty, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, ideas: [] }) }) });
  assert.equal(empty.root.hidden, false);
  assert.match(empty.root.children[1].textContent, /ещё не отправляли/);
});

test('a participant can confirm deletion of their idea and refresh the private history', async () => {
  const f = fixture(); const calls = []; let exists = true;
  await initializeIdeaHistory({ ...f, confirmImpl: () => true, fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === 'DELETE') { exists = false; return { ok: true, json: async () => ({ ok: true, deleted: true, image_cleanup: 'complete' }) }; }
    return { ok: true, status: 200, json: async () => ({ ok: true, ideas: exists ? [{
      id: '11111111-1111-4111-8111-111111111111', text: 'Моя тестовая идея', admin_status: 'new', ai_status: 'approved', image_status: 'none', image_count: 0,
    }] : [] }) };
  } });
  const remove = f.root.children[3].children[0].children.at(-1);
  await remove.listeners.click();
  assert.deepEqual(calls.map(call => [call.url, call.options.method || 'GET']), [
    ['/api/v1/me/ideas', 'GET'], ['/api/v1/ideas/11111111-1111-4111-8111-111111111111', 'DELETE'], ['/api/v1/me/ideas', 'GET'],
  ]);
  assert.match(f.root.children[1].textContent, /ещё не отправляли/);
});

test('refresh reads the current private idea status again', async () => {
  const f = fixture(); let reads = 0;
  await initializeIdeaHistory({ ...f, fetchImpl: async () => {
    reads++;
    return { ok: true, json: async () => ({ ok: true, ideas: [{
      id: '11111111-1111-4111-8111-111111111111', text: 'Тестовая идея',
      admin_status: 'new', ai_status: reads === 1 ? 'pending' : 'approved',
    }] }) };
  } });
  assert.equal(f.root.children[3].children[0].children[1].textContent, 'Ожидает проверки безопасности');
  f.root.children[4].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(f.root.children[3].children[0].children[1].textContent, 'Отправлено школьной команде');
});


test('older ideas load and bulk deletion enumerates all pages before confirmation', async () => {
  const f = fixture(), calls = [];
  const owner = '11111111-1111-4111-8111-111111111111';
  const first = '22222222-2222-4222-8222-222222222222', second = '33333333-3333-4333-8333-333333333333';
  const cursor = '1234567890123456.' + first;
  let deleted = false, confirmation = '';
  const fetchImpl = async (url, options = {}) => {
    calls.push([url, options.method]);
    if (options.method === 'DELETE') {
      if (url.endsWith(second)) deleted = true;
      return { ok: true, json: async () => ({ ok: true }) };
    }
    const older = url.includes('before=');
    return { ok: true, json: async () => ({ ok: true, owner_id: owner,
      ideas: deleted ? [] : [{ id: older ? second : first, text: 'Тестовая идея' }],
      has_more: !older && !deleted, next_cursor: older || deleted ? null : cursor }) };
  };
  await initializeIdeaHistory({ ...f, fetchImpl, confirmImpl: message => { confirmation = message; return true; } });
  assert.equal(f.root.children[5].hidden, false);
  f.root.children[5].listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.root.children[3].children.length, 2);
  assert.equal(f.root.children[5].hidden, true);
  await f.root.children[2].onclick();
  assert.match(confirmation, /2/);
  const deletes = calls.filter(([, method]) => method === 'DELETE');
  assert.deepEqual(deletes.map(([url]) => url), ['/api/v1/ideas/' + first, '/api/v1/ideas/' + second]);
  assert.match(f.root.children[1].textContent, /Удалены все ваши идеи: 2/);
});

test('bulk deletion refuses a different account even on the first refreshed page', async () => {
  const f = fixture();
  let reads = 0, deletes = 0, confirmations = 0;
  await initializeIdeaHistory({ ...f, confirmImpl: () => { confirmations++; return true; },
    fetchImpl: async (_url, options = {}) => {
      if (options.method === 'DELETE') deletes++;
      const owner = ++reads === 1 ? '11111111-1111-4111-8111-111111111111' : '33333333-3333-4333-8333-333333333333';
      return { ok: true, json: async () => ({ ok: true, owner_id: owner,
        ideas: [{ id: '22222222-2222-4222-8222-222222222222', text: 'Тестовая идея' }], has_more: false }) };
    } });
  await f.root.children[2].onclick();
  assert.equal(confirmations, 0);
  assert.equal(deletes, 0);
});

test('bulk deletion refuses a changed account during pagination', async () => {
  const f = fixture(), deletes = [];
  const first = '22222222-2222-4222-8222-222222222222';
  await initializeIdeaHistory({ ...f, confirmImpl: () => { throw Error('must not confirm'); },
    fetchImpl: async (url, options = {}) => {
      if (options.method === 'DELETE') deletes.push(url);
      const older = url.includes('before=');
      return { ok: true, json: async () => ({ ok: true,
        owner_id: older ? '33333333-3333-4333-8333-333333333333' : '11111111-1111-4111-8111-111111111111',
        ideas: [{ id: first, text: 'Тестовая идея' }], has_more: !older, next_cursor: older ? null : '1234567890123456.' + first }) };
    } });
  await f.root.children[2].onclick();
  assert.deepEqual(deletes, []);
  assert.match(f.root.children[1].textContent, /Удалено идей: 0/);
});
