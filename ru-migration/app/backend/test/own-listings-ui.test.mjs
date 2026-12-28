import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeOwnListings } from '../../web/own-listings.js';

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.textContent = ''; this.hidden = true; this.disabled = false; this.listeners = {}; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  remove() { this.removed = true; }
}

function firstCard(section) {
  const grid = section.children.find(child => child.className === 'ru-own-listings-grid');
  return grid?.children[0];
}

test('event owners can load applicant pages and clear them when the session changes', async () => {
  const section = new Element('section');
  const document = { getElementById: id => id === 'ruOwnListings' ? section : null, createElement: tag => new Element(tag) };
  const event = '11111111-1111-4111-8111-111111111111', owner = '22222222-2222-4222-8222-222222222222';
  const person = '33333333-3333-4333-8333-333333333333';
  const urls = [];
  await initializeOwnListings({ document, fetchImpl: async url => {
    urls.push(url);
    const data = url.startsWith('/api/v1/me/listings')
      ? { ok: true, owner_id: owner, listings: [{ id: event, title: 'Встреча', status: 'active', is_event: true }] }
      : { ok: true, viewer_id: url.includes('before=') ? 'changed' : owner,
        applicants: [{ user_id: person, first_name: 'Тест', status: 'pending' }], has_more: true, next_cursor: person };
    return { ok: true, status: 200, json: async () => data };
  } });
  const card = firstCard(section), show = card.children.find(x => x.textContent === 'Участники мероприятия');
  const people = card.children.find(x => x.className === 'ru-event-applicants');
  const next = card.children.find(x => x.textContent === 'Ещё участники');
  await show.listeners.click();
  assert.equal(next.hidden, false);
  assert.ok(people.children.some(x => x.textContent.includes('Тест')));
  await next.listeners.click();
  assert.match(urls.at(-1), /before=33333333/);
  assert.equal(people.children.length, 0); assert.equal(show.hidden, true);
});

test('new submissions and returning to the profile refresh own listings', async () => {
  const section = new Element('section'), events = {};
  let view = 'board', reads = 0;
  const document = { getElementById: id => id === 'ruOwnListings' ? section : id === 'mainContent'
    ? { getAttribute: () => view } : null, createElement: tag => new Element(tag),
    addEventListener: (name, fn) => { events[name] = fn; } };
  await initializeOwnListings({ document, fetchImpl: async () => ({ ok: true, status: 200,
    json: async () => ({ ok: true, listings: [{ id: 'one', title: 'Запись ' + ++reads, status: 'pending' }] }) }) });
  events['ru:listing-submitted'](); await new Promise(resolve => setImmediate(resolve));
  assert.equal(firstCard(section).children[0].textContent, 'Запись 2');
  events['famru:view-changed'](); assert.equal(reads, 2);
  view = 'profile'; events['famru:view-changed'](); await new Promise(resolve => setImmediate(resolve));
  assert.equal(firstCard(section).children[0].textContent, 'Запись 3');
});

test('own listing history renders statuses as text and never displays private storage fields', async () => {
  const section = new Element('section');
  let request;
  const document = { getElementById: id => id === 'ruOwnListings' ? section : null, createElement: tag => new Element(tag) };
  await initializeOwnListings({ document, confirmImpl: () => true, fetchImpl: async (url, options) => {
    request = { url, options };
    if (url !== '/api/v1/me/listings?summary=1') return { ok: true, status: 200, json: async () => ({ ok: true, deleted: true, image_cleanup: 'queued' }) };
    assert.equal(options.credentials, 'same-origin');
    return { ok: true, status: 200, json: async () => ({ ok: true, listings: [{
      id: '11111111-1111-4111-8111-111111111111', title: '<script>Тест</script>', description: 'Описание', status: 'pending', photo_status: 'pending',
      category: 'Учёба', price_text: 'Бесплатно', image_key: 'private/object/key', school_id: 'private-school',
    }] }) };
  } });
  assert.equal(section.hidden, false);
  const allText = JSON.stringify(section.children, (key, value) => key === 'parentElement' ? undefined : value);
  assert.match(allText, /На проверке/);
  assert.match(allText, /Фото ожидает проверки/);
  assert.match(allText, /<script>Тест<\/script>/);
  assert.doesNotMatch(allText, /private\/object\/key|private-school/);
  const card = firstCard(section);
  const actions = card.children.at(-1);
  assert.equal(actions.children[0].textContent, 'Удалить своё объявление');
  await actions.children[0].listeners.click();
  assert.equal(request.url, '/api/v1/listings/11111111-1111-4111-8111-111111111111');
  assert.equal(request.options.method, 'DELETE');
  assert.equal(request.options.credentials, 'same-origin');
  assert.equal(actions.children[0].textContent, 'Удалено');
  assert.match(actions.children[1].textContent, /фото будет очищено позже/);
});

test('own listing history does not create delete links from malformed server ids', async () => {
  const section = new Element('section');
  const document = { getElementById: id => id === 'ruOwnListings' ? section : null, createElement: tag => new Element(tag) };
  await initializeOwnListings({ document, fetchImpl: async () => ({ ok: true, status: 200,
    json: async () => ({ ok: true, listings: [{ id: '../../api/v1/me/account', title: 'Synthetic', status: 'pending' }] }) }) });
  const card = firstCard(section);
  assert.equal(card.children.some(child => child.className === 'ru-own-listing-actions'), false);
});

test('own listing history loads subsequent pages and clears cards when the account changes', async () => {
  const section = new Element('section');
  const document = { getElementById: () => section, createElement: tag => new Element(tag) };
  const cursor = '123456.11111111-1111-4111-8111-111111111111';
  let count = 0;
  await initializeOwnListings({ document, fetchImpl: async url => {
    count++;
    if (count === 1) return { ok: true, status: 200, json: async () => ({ ok: true, owner_id: 'a', has_more: true,
      next_cursor: cursor, listings: [{ id: 'one', title: 'Первое', status: 'active' }] }) };
    assert.equal(url, '/api/v1/me/listings?summary=1&before=' + encodeURIComponent(cursor));
    return { ok: true, status: 200, json: async () => ({ ok: true, owner_id: count === 2 ? 'a' : 'b',
      has_more: count === 2, next_cursor: cursor, listings: [{ id: 'two', title: 'Второе', status: 'pending' }] }) };
  } });
  const grid = section.children.find(child => child.className === 'ru-own-listings-grid');
  const more = section.children.find(child => child.className === 'ru-own-listing-more');
  await more.listeners.click();
  assert.equal(grid.children.length, 2);
  await more.listeners.click();
  assert.equal(grid.children.length, 0);
  assert.equal(more.hidden, true);
});

test('back navigation clears private listings and verifies the session again, ignoring stale responses', async () => {
  const section = new Element('section'), events = {};
  const document = { getElementById: () => section, createElement: tag => new Element(tag),
    defaultView: { addEventListener: (name, fn) => { events[name] = fn; } } };
  let release, calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return new Promise(resolve => { release = resolve; });
    return { ok: false, status: 401, json: async () => ({}) };
  };
  const initial = initializeOwnListings({ document, fetchImpl });
  events.pagehide();
  assert.equal(section.hidden, true);
  assert.deepEqual(section.children, []);
  release({ ok: true, status: 200, json: async () => ({ ok: true,
    listings: [{ id: 'one', title: 'Private old account', status: 'pending' }] }) });
  await initial;
  assert.deepEqual(section.children, []);
  events.pageshow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2);
  assert.equal(section.hidden, true);
  assert.equal(firstCard(section), undefined);
});

test('uncertain deletion checks ownership before allowing another attempt', async () => {
  const section = new Element('section'), calls = [];
  let checks = 0;
  const document = { getElementById: () => section, createElement: tag => new Element(tag) };
  await initializeOwnListings({ document, confirmImpl: () => true, fetchImpl: async (url, options) => {
    calls.push([url, options.method]);
    if (url === '/api/v1/me/listings?summary=1') return { ok: true, json: async () => ({ ok: true, owner_id: 'owner',
      listings: [{ id: '11111111-1111-4111-8111-111111111111', title: 'Тест', status: 'pending' }] }) };
    if (options.method === 'DELETE') throw Error('connection lost');
    if (++checks === 1) throw Error('offline');
    return { ok: true, json: async () => ({ ok: true, owner_id: 'owner', exists: false }) };
  } });
  const actions = firstCard(section).children.at(-1), [remove, status, check] = actions.children;
  await remove.listeners.click();
  assert.equal(remove.disabled, true); assert.equal(check.hidden, false);
  assert.match(status.textContent, /неизвестен/);
  await remove.listeners.click();
  assert.equal(calls.filter(([, method]) => method === 'DELETE').length, 1);
  await check.listeners.click();
  assert.equal(check.hidden, true); assert.match(status.textContent, /больше нет/);
});

test('a different account cannot confirm a deletion', async () => {
  const section = new Element('section');
  const document = { getElementById: () => section, createElement: tag => new Element(tag) };
  await initializeOwnListings({ document, confirmImpl: () => true, fetchImpl: async (url, options) => {
    if (url === '/api/v1/me/listings?summary=1') return { ok: true, json: async () => ({ ok: true, owner_id: 'first',
      listings: [{ id: '11111111-1111-4111-8111-111111111111', title: 'Тест', status: 'active' }] }) };
    if (options.method === 'DELETE') return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, json: async () => ({ ok: true, owner_id: 'second', exists: false }) };
  } });
  const [remove, status] = firstCard(section).children.at(-1).children;
  await remove.listeners.click();
  assert.equal(remove.disabled, true); assert.match(status.textContent, /Сеанс изменился/);
});
