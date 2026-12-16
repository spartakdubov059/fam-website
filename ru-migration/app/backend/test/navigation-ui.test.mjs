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
  assert.match(shellCss, /\.tabbar\s*\{[^}]*backdrop-filter:\s*blur\(36px\)/s);
  assert.match(shellCss, /\.tabbar-indicator\s*\{[^}]*var\(--spring\)/s);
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


test('profile tab opens the signed-in idea history before settings', () => {
  const f = fixture();
  const history = new Node('ruIdeaHistory'); history.hidden = false;
  f.nodes.set('ruIdeaHistory', history);
  initializeNavigation({ document: f.document });
  f.buttons[3].listeners.click();
  assert.deepEqual(history.scrolled, { behavior: 'smooth', block: 'start' });
});
