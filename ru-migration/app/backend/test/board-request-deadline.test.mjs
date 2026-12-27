import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPublicBoard } from '../../web/public-board.js';

class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.textContent = ''; this.hidden = false; this.open = false; }
  get childNodes() { return this.children; }
  append(...nodes) { this.children.push(...nodes); for (const node of nodes) node.parentNode = this; }
  replaceChildren(...nodes) { this.children = nodes; }
  insertBefore(node, reference) { const index = this.children.indexOf(reference); this.children.splice(index < 0 ? this.children.length : index, 0, node); node.parentNode = this; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners.close?.({ target: this }); }
  focus() { this.focused = true; }
}
function boardCard(root, index = 0) { return root.children.filter(node => node.className === 'ru-listing-card')[index]; }

function createFakeDocument() {
  const listeners = {}; const pulseCards = [];
  const pulseRoot = new FakeNode('section'); pulseRoot.id = 'ruPulse';
  const heading = new FakeNode('h2'); heading.textContent = 'Новости и опросы школы';
  const pulseFeed = new FakeNode('div'); pulseFeed.className = 'ru-pulse-feed'; pulseRoot.append(heading, pulseFeed);
  return {
    pulseCards,
    pulseRoot,
    body: new FakeNode('body'),
    createElement: tag => new FakeNode(tag),
    createDocumentFragment: () => new FakeNode('#fragment'),
    querySelectorAll: selector => selector === '#ruPulse .ru-pulse-card' ? pulseCards : [],
    getElementById: id => id === 'ruPulse' ? pulseRoot : null,
    addEventListener: (name, handler) => { listeners[name] = handler; },
    dispatchEvent: event => listeners[event.type]?.(event),
  };
}

test('a stalled event lookup does not disable a confirmed contact session', async () => {
  const root = new FakeNode('section'), document = createFakeDocument();
  const id = '11111111-1111-4111-8111-111111111111';
  let eventSignal, posted = false;
  const reply = body => ({ ok: true, status: 200, json: async () => body });
  await loadPublicBoard({ root, document, personalDataTimeoutMs: 10, fetchImpl: async (url, options = {}) => {
    if (url === '/api/v1/listings') return reply({ ok: true, listings: [{ id, title: 'Встреча', description: 'Тест',
      category: 'Афиша', is_event: true, event_type: 'limited', max_seats: 5 }] });
    if (url === '/api/v1/favorites/lookup') return reply({ ok: true, favorite_ids: [] });
    if (url === '/api/v1/me/listings/lookup') return reply({ ok: true, listing_ids: [] });
    if (url === '/api/v1/event-registrations') { eventSignal = options.signal; return new Promise(() => {}); }
    if (url === '/api/v1/listings/' + id + '/contact') {
      posted = true; return reply({ ok: true, status: 'approved', peer_id: '22222222-2222-4222-8222-222222222222' });
    }
    throw Error('unexpected URL ' + url);
  } });
  const form = boardCard(root).children.find(node => node.className === 'ru-contact-form');
  form.children[0].value = 'Вопрос';
  await form.listeners.submit({ preventDefault() {} });
  assert.equal(eventSignal.aborted, true);
  assert.equal(posted, true);
  assert.equal(form.children[2].textContent, 'Сообщение отправлено.');
});
