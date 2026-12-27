import test from 'node:test';
import assert from 'node:assert/strict';
import { heroDelayFor, initializeHeroCarousel } from '../../web/hero-carousel.js';

class FakeNode {
  constructor({ offsetLeft = 0, alt = '' } = {}) {
    this.offsetLeft = offsetLeft; this.alt = alt; this.scrollLeft = 0;
    this.children = []; this.attributes = {}; this.listeners = {};
    const classes = new Set();
    this.classList = { contains: name => classes.has(name), add: name => classes.add(name),
      remove: name => classes.delete(name), toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) };
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  dispatchEvent(event) { this.listeners[event.type]?.(event); }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  querySelector(selector) { return selector === 'img' ? this.image : null; }
  scrollTo({ left }) { this.scrollLeft = left; this.listeners.scroll?.(); }
}
function fixture() {
  const track = new FakeNode();
  track.children = [0, 320, 640].map((offsetLeft, index) => {
    const slide = new FakeNode({ offsetLeft }); slide.image = new FakeNode({ alt: `Баннер ${index + 1}` }); return slide;
  });
  const dots = new FakeNode();
  const rotation = new FakeNode();
  const mainContent = new FakeNode();
  mainContent.setAttribute('data-ru-active-view', 'board');
  const previous = new FakeNode(); const next = new FakeNode();
  const callbacks = new Map(); let timerId = 0;
  const timerApi = {
    setTimeout(callback, delay) { const id = ++timerId; callbacks.set(id, { callback, delay }); return id; },
    clearTimeout(id) { callbacks.delete(id); },
    tick() { for (const [id, timer] of [...callbacks]) { callbacks.delete(id); timer.callback(); } },
    get activeCount() { return callbacks.size; },
    get delays() { return [...callbacks.values()].map(timer => timer.delay); },
  };
  const eventListeners = {};
  const document = { createElement: () => new FakeNode(), getElementById: id => ({
    bannerCarousel: track, ruHeroDots: dots, ruHeroRotation: rotation, ruHeroPrevious: previous, ruHeroNext: next, mainContent,
  })[id] || null, hidden: false, addEventListener: (name, fn) => { eventListeners[name] = fn; },
    defaultView: { matchMedia: () => ({ matches: false }) } };
  return { document, track, dots, rotation, previous, next, mainContent, timerApi, eventListeners };
}

test('rotation pauses outside the board and starts a fresh delay on return', () => {
  const f = fixture();
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  f.mainContent.setAttribute('data-ru-active-view', 'messages');
  f.eventListeners['famru:view-changed']();
  assert.equal(f.timerApi.activeCount, 0);
  f.timerApi.tick();
  assert.equal(f.track.scrollLeft, 0);
  f.mainContent.setAttribute('data-ru-active-view', 'board');
  f.eventListeners['famru:view-changed']();
  assert.deepEqual(f.timerApi.delays, [4200]);
  f.timerApi.tick();
  assert.equal(f.track.scrollLeft, 320);
  assert.equal(f.timerApi.activeCount, 1);
});

test('winter slides allow time to read and ordinary slides retain their delay', () => {
  const winter = { body: { classList: { contains: () => true }, dataset: { winterTime: 'evening' } } };
  const pulse = { classList: { contains: name => name === 'hero-pulse-slide' } };
  assert.equal(heroDelayFor(pulse, {}), 4200);
  assert.equal(heroDelayFor(pulse, winter), 12000);
  assert.equal(heroDelayFor({}, winter), 7000);
  const quote = { querySelector: selector => selector === '.winter-campaign-copy strong' ? { textContent: 'а'.repeat(200) } : null };
  assert.equal(heroDelayFor(quote, winter), 20000);
});

test('banner carousel creates accessible dots and advances through local slides', () => {
  const f = fixture();
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  assert.equal(f.dots.children.length, 3);
  assert.match(f.dots.children[0].getAttribute('aria-label'), /Баннер 1/);
  f.next.listeners.click();
  assert.equal(f.track.scrollLeft, 320);
  assert.equal(f.dots.children[1].getAttribute('aria-pressed'), 'true');
  f.previous.listeners.click();
  assert.equal(f.track.scrollLeft, 0);
  assert.equal(f.dots.children[0].getAttribute('aria-pressed'), 'true');
});

test('banner carousel rotates automatically and can be paused by the user', () => {
  const f = fixture();
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  assert.deepEqual(f.timerApi.delays, [4200]);
  assert.equal(f.rotation.getAttribute('aria-label'), 'Остановить автопрокрутку');
  f.timerApi.tick();
  assert.equal(f.track.scrollLeft, 320);
  f.rotation.listeners.click();
  assert.equal(f.timerApi.activeCount, 0);
  assert.equal(f.rotation.getAttribute('aria-pressed'), 'false');
  f.dots.children[2].listeners.click();
  assert.equal(f.track.scrollLeft, 640);
  assert.equal(f.dots.children[2].getAttribute('aria-pressed'), 'true');
});

test('carousel rebuilds accessible dots when school feed slides are added dynamically', () => {
  const f = fixture();
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  const pulse = new FakeNode({ offsetLeft: 0 });
  f.track.children.unshift(pulse);
  f.track.children.slice(1).forEach((slide, index) => { slide.offsetLeft = (index + 1) * 320; });
  f.track.dispatchEvent(new Event('famru:hero-slides-changed'));
  assert.equal(f.dots.children.length, 4);
  assert.equal(f.track.scrollLeft, 320, 'the currently selected original banner remains selected after insertion');
  f.dots.children[0].listeners.click();
  assert.equal(f.track.scrollLeft, 0);
  assert.equal(f.dots.children[0].getAttribute('aria-pressed'), 'true');
});

test('carousel pauses for keyboard focus and resumes after focus leaves', async () => {
  const f = fixture();
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  assert.equal(f.timerApi.activeCount, 1);
  f.document.hidden = true;
  f.eventListeners.visibilitychange();
  assert.equal(f.timerApi.activeCount, 0, 'a hidden page does not rotate slides');
  f.document.hidden = false;
  f.eventListeners.visibilitychange();
  assert.equal(f.timerApi.activeCount, 1, 'rotation resumes when the visible page returns');
  f.track.listeners.focusin();
  assert.equal(f.timerApi.activeCount, 0);
  assert.equal(f.rotation.getAttribute('aria-label'), 'Остановить автопрокрутку');
  f.track.listeners.focusout();
  await Promise.resolve();
  assert.equal(f.timerApi.activeCount, 1);
});

test('reduced-motion preference requires explicit rotation', () => {
  const reduced = fixture();
  reduced.document.defaultView.matchMedia = () => ({ matches: true });
  initializeHeroCarousel({ document: reduced.document, timerApi: reduced.timerApi });
  assert.equal(reduced.timerApi.activeCount, 0);
  assert.equal(reduced.rotation.getAttribute('aria-pressed'), 'false');
  reduced.rotation.listeners.click();
  assert.equal(reduced.timerApi.delays[0], 4200, 'a user can explicitly enable rotation');
});

test('touch interaction resumes rotation after release without treating touch hover as a mouse', () => {
  const f = fixture();
  const windowListeners = {};
  f.document.defaultView.addEventListener = (name, fn) => { windowListeners[name] = fn; };
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  f.track.listeners.pointerdown({ pointerId: 7, isPrimary: true });
  f.track.listeners.focusin({ target: { matches: () => false } });
  assert.equal(f.timerApi.activeCount, 0);
  windowListeners.pointerup({ pointerId: 8 });
  assert.equal(f.timerApi.activeCount, 0);
  windowListeners.pointerup({ pointerId: 7 });
  assert.equal(f.timerApi.activeCount, 1);
  f.timerApi.tick();
  assert.equal(f.track.scrollLeft, 320);
});

test('carousel scroll coordinates are relative to the first slide', () => {
  const f = fixture();
  for (const slide of f.track.children) slide.offsetLeft += 80;
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  f.next.listeners.click();
  assert.equal(f.track.scrollLeft, 320);
  assert.equal(f.dots.children[1].getAttribute('aria-pressed'), 'true');
});

test('active slide follows scroll and remains stable during repeated scroll events', () => {
  const f = fixture();
  initializeHeroCarousel({ document: f.document, timerApi: f.timerApi });
  assert.equal(f.track.children[0].classList.contains('is-active'), true);
  f.next.listeners.click();
  assert.equal(f.track.children[0].classList.contains('is-active'), false);
  assert.equal(f.track.children[1].classList.contains('is-active'), true);
  let additions = 0;
  const active = f.track.children[1].classList;
  active.add = () => { additions++; };
  f.track.listeners.scroll();
  assert.equal(additions, 0, 'unchanged slides must not restart animations');
  f.previous.listeners.click();
  assert.equal(f.track.children[1].classList.contains('is-active'), false);
});
