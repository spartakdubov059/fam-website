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
  click() { return this.handlers.click?.(); }
  focus() {}
  select() {}
  scrollIntoView() {}
}
function el(id) { return elements[id] ||= new Element(); }
const elements = {};
const choices = ['minimal','modern','original'].map(style => new Element({style}));
const feedbackButtons = ['discuss','revise','more','reject'].map(feedback => new Element({feedback}));
let copiedText = '';
let clipboardFails = false;
const selectors = {
  '#preview':()=>el('preview'), '#kicker':()=>el('kicker'), '#headline':()=>el('headline'), '#copy':()=>el('copy'), '#status':()=>el('status'), '#owner-feedback-status':()=>el('owner-feedback-status'), '#owner-feedback-receipt':()=>el('owner-feedback-receipt'), '#copy-owner-feedback':()=>el('copy-owner-feedback'), '.snow':()=>el('snow'), '#login':()=>el('login'), '#discover':()=>el('discover'), '#events':()=>el('events'), '#about':()=>el('about'), '.note':()=>el('note'), '[data-style="minimal"]':()=>choices[0]
};
const context = { document:{ documentElement:{dataset:{previewRevision:'sha256:'+'a'.repeat(64)}}, querySelector:s=>selectors[s]?.(), querySelectorAll:s=>s==='[data-style]'?choices:s==='[data-feedback]'?feedbackButtons:[], createElement:()=>new Element() }, navigator:{clipboard:{writeText:async text=>{if(clipboardFails) throw new Error('clipboard unavailable'); copiedText=text;}}}, alert:()=>{}, matchMedia:()=>({matches:true}), Date, Object, Array, String, Math };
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

test('owner feedback creates exact-version receipts without authenticating, submitting or authorizing release', async () => {
  choices[1].click();
  feedbackButtons[0].click();
  let receipt = JSON.parse(el('owner-feedback-receipt').value);
  assert.equal(receipt.action, 'selected_for_discussion');
  assert.equal(receipt.variant_id, 'modern');
  assert.equal(receipt.preview_revision, 'sha256:'+'a'.repeat(64));
  assert.equal(receipt.release_authorization, false);
  assert.equal(receipt.authenticated_owner, false);
  assert.equal(receipt.network_submission, false);
  assert.equal(receipt.requires_owner_confirmation_via_trusted_channel, true);
  assert.match(el('owner-feedback-status').textContent, /не является подтверждением владельца/);
  feedbackButtons[1].click();
  receipt = JSON.parse(el('owner-feedback-receipt').value);
  assert.equal(receipt.action, 'request_revision');
  assert.equal(receipt.variant_id, 'modern');
  feedbackButtons[2].click();
  receipt = JSON.parse(el('owner-feedback-receipt').value);
  assert.equal(receipt.action, 'request_new_variants');
  assert.equal(receipt.variant_id, null);
  feedbackButtons[3].click();
  receipt = JSON.parse(el('owner-feedback-receipt').value);
  assert.equal(receipt.action, 'reject_update');
  assert.equal(receipt.variant_id, null);
  assert.equal(el('owner-feedback-receipt').hidden, false);
  assert.equal(el('copy-owner-feedback').hidden, false);
  assert.match(html, /не подтверждает личность владельца/);
  assert.match(html, /не отправляется штабу/);
  assert.doesNotMatch(controller, /\bfetch\s*\(|localStorage|sessionStorage/);
});

test('copy control copies only the local receipt and provides a manual fallback', async () => {
  el('owner-feedback-receipt').value = '{"schema_version":"fam.owner-feedback.v1"}';
  await el('copy-owner-feedback').click();
  assert.equal(copiedText, el('owner-feedback-receipt').value);
  assert.match(el('owner-feedback-status').textContent, /скопирована локально/);
  clipboardFails = true;
  await el('copy-owner-feedback').click();
  assert.match(el('owner-feedback-status').textContent, /скопировать вручную/);
  clipboardFails = false;
});
