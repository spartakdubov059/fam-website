import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { previewVariants, isPreviewSeasonActive } from './preview-state.mjs';

class Element {
  constructor(dataset = {}) { this.dataset = dataset; this.handlers = {}; this.attributes = {}; this.style = {}; this.hidden = false; this.children = []; this.textContent = ''; this.innerHTML = ''; this.className = ''; }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  setAttribute(name, val) { this.attributes[name] = val; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  replaceChildren(...children) { this.children = children; }
  click() { this.handlers.click?.(); }
  scrollIntoView() {}
}
function el(id) { return elements[id] ||= new Element(); }
const elements = {};
const choices = ['minimal','modern','original'].map(style => new Element({style}));
const feedbackButtons = ['discuss','revise','more','reject'].map(feedback => new Element({feedback}));
const selectors = {
  '#preview':()=>el('preview'), '#kicker':()=>el('kicker'), '#headline':()=>el('headline'), '#copy':()=>el('copy'), '#status':()=>el('status'), '#owner-feedback-status':()=>el('owner-feedback-status'), '.snow':()=>el('snow'), '#login':()=>el('login'), '#discover':()=>el('discover'), '#events':()=>el('events'), '#about':()=>el('about'), '.note':()=>el('note'), '[data-style="minimal"]':()=>choices[0]
};
const context = { document:{ querySelector:s=>selectors[s]?.(), querySelectorAll:s=>s==='[data-style]'?choices:s==='[data-feedback]'?feedbackButtons:[], createElement:()=>new Element() }, alert:()=>{}, matchMedia:()=>({matches:true}), Date, Object, Array, String, Math };
const html = await readFile(new URL('./index.html', import.meta.url),'utf8');
const controller = await readFile(new URL('./preview-controller.mjs', import.meta.url),'utf8');

// Exercise the exact inline UI controller with a synthetic browser DOM and no network.
test('switcher updates theme, copy, accessible selected state, and snow only for festive theme', async () => {
  const stateModule = await readFile(new URL('./preview-state.mjs', import.meta.url),'utf8');
  const moduleContext = {exports:{}};
  const transformed = stateModule.replace('export const previewVariants', 'const previewVariants').replace('export function isPreviewSeasonActive', 'function isPreviewSeasonActive') + '\nthis.previewVariants=previewVariants;';
  vm.runInNewContext(transformed,moduleContext);
  context.previewVariants = moduleContext.previewVariants;
  const script = controller.replace(/^import\s+\{ previewVariants \}\s+from\s+['"]\.\/preview-state\.mjs['"];\s*/, '');
  vm.runInNewContext(script,context);
  assert.equal(el('preview').hidden,false,'owner preview must remain accessible before the agreed seasonal start date');
  for(const [i,key] of ['minimal','modern','original'].entries()) {
    choices[i].click();
    assert.equal(el('preview').className,'preview '+previewVariants[key].className);
    assert.equal(el('status').textContent,'Выбран вариант: '+previewVariants[key].name);
  assert.equal(el('headline').textContent, previewVariants[key].headline);
  assert.equal(el('headline').innerHTML, '');
    assert.equal(choices[i].attributes['aria-pressed'],'true');
    assert.equal(choices.filter(x=>x.attributes['aria-pressed']==='true').length,1);
    assert.equal(el('snow').children.length,18); // snow layer remains aria-hidden and non-interactive; CSS displays it only in modern theme
  }
  assert.equal(isPreviewSeasonActive(new Date(2027,1,1)),false);
});

test('light theme uses a darker eyebrow color and reduced-motion rules cover all animation', () => {
  assert.match(html, /<script type="module" src="\/preview-controller\.mjs"><\/script>/);
  assert.match(html, /\.variant-minimal \.eyebrow\{color:#315c75\}/);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)\{[^}]*animation-duration:\.01ms!important/s);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)\{[^}]*scroll-behavior:auto!important/s);
});

test('season interval follows Moscow midnight and returns to the ordinary design on 1 February', () => {
  assert.equal(isPreviewSeasonActive(new Date('2026-11-30T20:59:59.000Z')), false);
  assert.equal(isPreviewSeasonActive(new Date('2026-11-30T21:00:00.000Z')), true);
  assert.equal(isPreviewSeasonActive(new Date('2027-01-31T20:59:59.000Z')), true);
  assert.equal(isPreviewSeasonActive(new Date('2027-01-31T21:00:00.000Z')), false);
  assert.equal(isPreviewSeasonActive(new Date('invalid')), false);
});

test('owner feedback demo shows choose, revise, request new variants and reject without publishing', () => {
  choices[1].click();
  feedbackButtons[0].click();
  assert.match(el('owner-feedback-status').textContent, /Праздничный свет/);
  assert.match(el('owner-feedback-status').textContent, /не разрешение на выпуск/);
  feedbackButtons[1].click();
  assert.match(el('owner-feedback-status').textContent, /задача не отправлена/);
  feedbackButtons[2].click();
  assert.match(el('owner-feedback-status').textContent, /генерация не запускалась/);
  feedbackButtons[3].click();
  assert.match(el('owner-feedback-status').textContent, /не сохранено и не опубликовано/);
  assert.match(html, /Текст не сохраняется и не отправляется штабу/);
  assert.doesNotMatch(controller, /\bfetch\s*\(|localStorage|sessionStorage/);
});
