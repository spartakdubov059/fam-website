import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initializeNavigation } from '../../web/navigation.js';

const shellCss = await readFile(new URL('../../web/shell.css', import.meta.url), 'utf8');
const boardCss = await readFile(new URL('../../web/public-board.css', import.meta.url), 'utf8');

class Node {
  constructor(id = '') { this.id = id; this.attributes = {}; this.listeners = {}; this.scrolled = null; this.clicked = 0; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  scrollIntoView(options) { this.scrolled = options; }
  click() { this.clicked++; this.listeners.click?.(); }
}
function fixture() {
  const buttons = ['board', 'favorites', 'messages', 'profile'].map(view => {
    const button = new Node(); button.setAttribute('data-ru-view', view); return button;
  });
  const nodes = new Map([
    ['ruTabbar', { setAttribute(name, value) { this[name] = value; }, querySelectorAll: () => buttons }],
    ['publicListings', new Node('publicListings')],
    ['ruAfishaFeed', new Node('ruAfishaFeed')],
    ['ruPulse', new Node('ruPulse')],
    ['ruBoardCategoryAfisha', new Node('ruBoardCategoryAfisha')],
    ['ruOpenMessages', new Node('ruOpenMessages')],
    ['ruMessages', new Node('ruMessages')],
    ['mainContent', new Node('mainContent')],
    ['ruProfileSettings', new Node('ruProfileSettings')],
  ]);
  let favoriteClicked = 0;
  return { buttons, nodes, document: { getElementById: id => nodes.get(id) || null,
    querySelector: selector => selector.includes('data-view="favorites"') ? { click: () => { favoriteClicked++; } } : null,
    get favoriteClicked() { return favoriteClicked; } } };
}

test('mobile navigation retains the original floating glass tab bar styling', () => {
  assert.match(shellCss, /\.tabbar\s*\{[^}]*backdrop-filter:\s*blur\(42px\)/s);
  assert.match(shellCss, /\.tabbar-indicator\s*\{[^}]*transition:\s*translate\s*\.34s/s);
  assert.match(boardCss, /#mainContent:not\(\[data-ru-active-view="profile"\]\) > #ruIdeaHistory[^}]*display:\s*none\s*!important/s);
});

test('mobile messages and profile navigation open or locate their same-page sections', () => {
  const f = fixture();
  initializeNavigation({ document: f.document });
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-active-view'), 'board');
  f.buttons[2].listeners.click();
  assert.equal(f.nodes.get('ruOpenMessages').clicked, 1);
  assert.deepEqual(f.nodes.get('ruMessages').scrolled, { behavior: 'smooth', block: 'start' });
  f.buttons[3].listeners.click();
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-active-view'), 'profile');
  assert.deepEqual(f.nodes.get('ruProfileSettings').scrolled, { behavior: 'smooth', block: 'start' });
});

test('mobile favorites navigation selects the saved-only board view', () => {
  const f = fixture();
  initializeNavigation({ document: f.document });
  f.buttons[1].listeners.click();
  assert.equal(f.document.favoriteClicked, 1);
  assert.equal(f.nodes.get('publicListings').getAttribute('data-ru-board-view'), 'favorites');
  assert.deepEqual(f.nodes.get('publicListings').scrolled, { behavior: 'smooth', block: 'start' });
  assert.equal(f.buttons[1].getAttribute('aria-pressed'), 'true');
});

test('returning from favorites restores the all-listings view', () => {
  const f = fixture();
  let allClicked = 0;
  f.document.querySelector = selector => selector.includes('data-view="all"')
    ? { click() { allClicked++; } } : null;
  initializeNavigation({ document: f.document });
  f.nodes.get('publicListings').setAttribute('data-ru-board-view', 'favorites');
  f.buttons[0].listeners.click();
  assert.equal(f.nodes.get('publicListings').getAttribute('data-ru-board-view'), 'all');
  assert.equal(allClicked, 1);
});


test('profile tab opens the signed-in idea history before settings', () => {
  const f = fixture();
  const history = new Node('ruIdeaHistory'); history.hidden = false;
  f.nodes.set('ruIdeaHistory', history);
  initializeNavigation({ document: f.document });
  f.buttons[3].listeners.click();
  assert.deepEqual(history.scrolled, { behavior: 'smooth', block: 'start' });
});

test('tab indicator follows the selected icon using translation and updates on resize', () => {
  const f = fixture();
  const bar = f.nodes.get('ruTabbar');
  bar.clientLeft = 1; bar.clientTop = 1;
  bar.getBoundingClientRect = () => ({ left: 10, top: 20 });
  const indicator = { style: {}, offsetWidth: 42, offsetHeight: 42 };
  f.nodes.set('ruTabIndicator', indicator);
  let resize;
  f.document.defaultView = { addEventListener: (name, fn) => { if (name === 'resize') resize = fn; } };
  f.buttons.forEach((button, index) => {
    button.querySelector = () => ({ getBoundingClientRect: () => ({ left: 20 + index * 60, top: 25, width: 42, height: 42 }) });
  });
  f.buttons[0].setAttribute('aria-pressed', 'true');
  initializeNavigation({ document: f.document });
  assert.equal(indicator.style.translate, '9px 4px');
  f.buttons[2].click();
  assert.equal(indicator.style.translate, '129px 4px');
  resize();
  assert.equal(indicator.style.translate, '129px 4px');
});

test('dragging tabs selects the nearest view and cancellation preserves the current view', () => {
  const f = fixture();
  const bar = f.nodes.get('ruTabbar');
  bar.clientLeft = 1; bar.clientTop = 1;
  bar.getBoundingClientRect = () => ({ left: 0, top: 0, height: 60 });
  bar.classList = { add() {}, remove() {} };
  const indicator = { style: {}, offsetWidth: 42, offsetHeight: 42, classList: { add() {}, remove() {} } };
  f.nodes.set('ruTabIndicator', indicator);
  f.buttons.forEach((button, index) => {
    button.querySelector = () => ({ getBoundingClientRect: () => ({ left: 10 + index * 60, top: 2, width: 42, height: 42 }) });
    button.setPointerCapture = () => {};
    button.classList = { toggle() {}, add() {}, remove() {} };
  });
  f.buttons[0].setAttribute('aria-pressed', 'true');
  initializeNavigation({ document: f.document });
  const source = f.buttons[0];
  source.listeners.pointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 31, clientY: 20 });
  source.listeners.pointermove({ pointerId: 1, clientX: 151 });
  source.listeners.pointerup({ type: 'pointerup', pointerId: 1, clientX: 151, clientY: 20 });
  assert.equal(f.buttons[2].getAttribute('aria-pressed'), 'true');
  source.listeners.click({ detail: 1 });
  assert.equal(f.buttons[2].getAttribute('aria-pressed'), 'true', 'the synthetic click after a drag is suppressed');
  source.listeners.pointerdown({ isPrimary: true, button: 0, pointerId: 2, clientX: 31, clientY: 20 });
  source.listeners.pointermove({ pointerId: 2, clientX: 211 });
  source.listeners.pointercancel({ type: 'pointercancel', pointerId: 2 });
  assert.equal(f.buttons[2].getAttribute('aria-pressed'), 'true');
  source.listeners.pointerdown({ isPrimary: true, button: 0, pointerId: 3, clientX: 31, clientY: 20 });
  source.listeners.pointerup({ type: 'pointerup', pointerId: 3, clientX: 211, clientY: 20 });
  assert.equal(f.buttons[3].getAttribute('aria-pressed'), 'true', 'coalesced touch movement still selects the final tab');
  source.listeners.click({ detail: 1 });
  assert.equal(f.buttons[3].getAttribute('aria-pressed'), 'true');
});

test('home link selects the board and returns to the top with reduced motion', () => {
  const f = fixture();
  const home = new Node('home');
  const select = f.document.querySelector;
  f.document.querySelector = selector => selector.startsWith('a.logo') ? home : select(selector);
  const scrolls = [];
  f.document.defaultView = { matchMedia: () => ({ matches: true }), scrollTo: options => scrolls.push(options) };
  initializeNavigation({ document: f.document });
  f.buttons[1].click();
  let prevented = false;
  home.listeners.click({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(f.buttons[0].getAttribute('aria-pressed'), 'true');
  assert.deepEqual(scrolls, [{ top: 0, behavior: 'instant' }, { top: 0, behavior: 'instant' }]);
});

test('header and conversation links select messages without reopening the inbox', () => {
  const f = fixture();
  const events = {};
  f.document.addEventListener = (name, fn) => { events[name] = fn; };
  initializeNavigation({ document: f.document });
  f.nodes.get('ruOpenMessages').listeners.click();
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-active-view'), 'messages');
  assert.equal(f.nodes.get('ruOpenMessages').clicked, 0);
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-direction'), 'forward');
  f.buttons[3].click();
  f.buttons[0].click();
  events['famru:open-message']();
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-active-view'), 'messages');
  assert.equal(f.nodes.get('ruOpenMessages').clicked, 0);
  f.buttons[0].click();
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-direction'), 'back');
});

test('tabs support direct links and browser history without adding entries on restore', () => {
  const f = fixture();
  const events = {}, entries = [];
  const location = { hash: '#messages' };
  f.document.defaultView = {
    location,
    history: { pushState(_state, _title, url) { entries.push(url); location.hash = url; } },
    addEventListener(name, fn) { events[name] = fn; },
  };
  initializeNavigation({ document: f.document });
  const active = () => f.nodes.get('mainContent').getAttribute('data-ru-active-view');
  assert.equal(active(), 'messages');
  assert.deepEqual(entries, []);
  f.buttons[1].click();
  f.buttons[3].click();
  assert.equal(active(), 'profile');
  assert.deepEqual(entries, ['#favorites', '#profile']);
  location.hash = '#favorites'; events.popstate(); events.hashchange();
  assert.equal(active(), 'favorites');
  assert.deepEqual(entries, ['#favorites', '#profile']);
  location.hash = ''; events.popstate();
  assert.equal(active(), 'board');
  location.hash = '#unknown'; events.hashchange();
  assert.equal(active(), 'board');
});

test('public afisha and notification links restore their views without toggling twice', () => {
  const f = fixture(), events = {}, entries = [];
  const location = { hash: '#afisha' };
  const tile = new Node(), notification = new Node();
  let selected = false;
  tile.classList = { contains: () => selected };
  tile.click = () => { selected = true; tile.clicked++; };
  notification.setAttribute('aria-expanded', 'false');
  notification.click = () => {
    notification.clicked++;
    notification.setAttribute('aria-expanded', String(notification.getAttribute('aria-expanded') !== 'true'));
    notification.listeners.click?.();
  };
  f.nodes.set('ruOpenNotifications', notification);
  const select = f.document.querySelector;
  f.document.querySelector = selector => selector.includes('data-ru-category') ? tile : select(selector);
  f.document.defaultView = { location, history: { pushState(_s, _t, hash) { entries.push(hash); location.hash = hash; },
    replaceState(_s, _t, hash) { location.hash = hash; } },
    addEventListener(name, fn) { events[name] = fn; } };
  initializeNavigation({ document: f.document });
  assert.equal(tile.clicked, 1);
  events.hashchange();
  assert.equal(tile.clicked, 1);
  location.hash = '#notifications'; events.hashchange();
  assert.equal(notification.getAttribute('aria-expanded'), 'true');
  events.popstate();
  assert.equal(notification.clicked, 1);
  f.buttons[2].click();
  assert.equal(notification.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(entries, ['#messages']);
  location.hash = '#notifications'; events.hashchange();
  notification.click();
  assert.equal(location.hash, '#board');
  assert.equal(notification.getAttribute('aria-expanded'), 'false');
});

test('listing shortcut opens the board form without toggling an already open form', () => {
  const f = fixture();
  const form = new Node('ruListingForm');
  form.hidden = true;
  form.setAttribute('data-ru-listing-ready', 'true');
  const create = new Node('ruCreateListing');
  create.addEventListener('click', () => { form.hidden = false; });
  f.nodes.set('ruListingForm', form);
  f.nodes.set('ruCreateListing', create);
  const events = {};
  f.document.defaultView = { location: { hash: '#create-listing' },
    addEventListener(type, fn) { events[type] = fn; } };
  initializeNavigation({ document: f.document });
  assert.equal(form.hidden, false);
  assert.equal(create.clicked, 1);
  events.hashchange();
  assert.equal(create.clicked, 1);
  assert.deepEqual(form.scrolled, { block: 'center' });
});

test('idea and moderation links wait for authenticated sections and never scroll hidden panels', () => {
  const f = fixture();
  const events = {};
  f.document.addEventListener = (name, handler) => { events[name] = handler; };
  const location = { hash: '#propose-idea' };
  f.document.defaultView = { location, addEventListener(name, handler) { events[name] = handler; } };
  initializeNavigation({ document: f.document });
  assert.equal(f.nodes.get('mainContent').getAttribute('data-ru-active-view'), 'profile');
  assert.equal(location.hash, '#propose-idea');
  const idea = new Node('ruIdeaForm');
  idea.parentElement = { hidden: true };
  f.nodes.set('ruIdeaForm', idea);
  events['ru:listing-workflows-ready']();
  assert.equal(idea.scrolled, null);
  idea.parentElement.hidden = false;
  events['ru:listing-workflows-ready']();
  assert.deepEqual(idea.scrolled, { block: 'center', behavior: 'smooth' });
  location.hash = '#moderation';
  const moderation = new Node('ruModeration');
  moderation.hidden = true;
  f.nodes.set('ruModeration', moderation);
  events.hashchange();
  assert.equal(moderation.scrolled, null);
  moderation.hidden = false;
  events['ru:moderation-ready']();
  assert.deepEqual(moderation.scrolled, { block: 'center', behavior: 'smooth' });
});

test('listing deep link waits for authentication before opening the form', () => {
  const f = fixture(), events = {};
  const form = new Node('ruListingForm');
  form.hidden = true;
  const create = new Node('ruCreateListing');
  create.addEventListener('click', () => { form.hidden = false; });
  f.nodes.set('ruListingForm', form);
  f.nodes.set('ruCreateListing', create);
  f.document.addEventListener = (name, handler) => { events[name] = handler; };
  f.document.defaultView = { location: { hash: '#create-listing' } };
  initializeNavigation({ document: f.document });
  assert.equal(create.clicked, 0);
  form.setAttribute('data-ru-listing-ready', 'true');
  events['ru:listing-workflows-ready']();
  assert.equal(create.clicked, 1);
  assert.equal(form.hidden, false);
});
