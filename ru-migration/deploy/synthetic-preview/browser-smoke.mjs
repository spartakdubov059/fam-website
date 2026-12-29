// Mobile browser smoke for the isolated preview. Requires an installed Chromium.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createSyntheticPreview } from './server.mjs';

const executable = process.env.FAM_RU_CHROMIUM;
if (!executable) throw Error('Set FAM_RU_CHROMIUM');
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = 'http://127.0.0.1:' + port, token = randomBytes(32).toString('base64url');
const server = createSyntheticPreview({ origin, accessToken: token });
await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
const profile = await mkdtemp(join(tmpdir(), 'volna-preview-browser-'));
const args = ['--headless', '--disable-gpu', '--remote-debugging-port=0', '--user-data-dir=' + profile];
if (process.env.FAM_RU_CHROMIUM_NO_SANDBOX === '1') args.push('--no-sandbox');
const chrome = spawn(executable, [...args, 'about:blank'], { stdio: 'ignore' });
let socket;
try {
  let page;
  for (let i = 0; i < 200 && chrome.exitCode === null; i++) {
    try {
      const debugPort = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
      const pages = await (await fetch('http://127.0.0.1:' + debugPort + '/json/list')).json();
      page = pages.find(p => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) break;
    } catch {}
    await delay(100);
  }
  assert.ok(page, 'Chromium debugging endpoint unavailable');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0; const pending = new Map(), errors = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id, timer = setTimeout(() => { pending.delete(key); reject(Error(method + ' timeout')); }, 15000);
    pending.set(key, { resolve, reject, timer }); socket.send(JSON.stringify({ id: key, method, params }));
  });
  socket.onmessage = event => {
    const msg = JSON.parse(event.data), task = pending.get(msg.id);
    if (task) { pending.delete(msg.id); clearTimeout(task.timer); msg.error ? task.reject(Error(msg.error.message)) : task.resolve(msg.result); }
    if (msg.method === 'Fetch.requestPaused') void send('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(e => errors.push(e.message));
    if (msg.method === 'Fetch.authRequired') void send('Fetch.continueWithAuth', { requestId: msg.params.requestId,
      authChallengeResponse: { response: 'ProvideCredentials', username: 'demo', password: token } }).catch(e => errors.push(e.message));
  };
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 200; i++) { try { if (await evaluate(expression)) return; } catch {} await delay(100); }
    const state = await evaluate("JSON.stringify({path:location.pathname, ready:document.readyState, messagesHidden:document.querySelector('#ruOpenMessages')?.hidden})").catch(() => '');
    throw Error('Browser condition failed: ' + expression + ' ' + errors.join(',') + ' ' + state);
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { handleAuthRequests: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: origin + '/auth/yandex/start' });
  await until("!!document.querySelector('button[value=student]')");
  await evaluate("document.querySelector('button[value=student]').click()");
  await until("location.pathname === '/' && document.readyState === 'complete' && !!document.querySelector('#ruListingForm')");
  await until("fetch('/api/v1/listings').then(r=>r.json()).then(x=>x.listings.length===3)");
  await until("fetch('/api/v1/listings?category=Афиша').then(r=>r.json()).then(x=>x.listings.length===1)");
  await until("fetch('/api/v1/pulse').then(r=>r.json()).then(x=>x.polls.length===1)");
  await until("!!document.querySelector('#bannerCarousel') && !!document.querySelector('#ruOpenMessages')");
  assert.equal(await evaluate('window.innerWidth'), 390);
  await until("document.querySelector('#ruListingForm')?.dataset.ruListingReady === 'true'");
  await evaluate("document.querySelector('#ruCreateListing').click()");
  await until("document.querySelector('#ruListingDialog').open");
  await evaluate(`(() => {
    const form = document.querySelector('#ruListingForm');
    form.elements.title.value = 'Тестовый блокнот';
    form.elements.description.value = 'Синтетическое объявление для проверки.';
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#527abb'; ctx.fillRect(0, 0, 32, 32);
    return new Promise(resolve => canvas.toBlob(blob => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'synthetic.png', { type:'image/png' }));
      form.elements.photo.files = transfer.files;
      form.requestSubmit(); resolve(true);
    }, 'image/png'));
  })()`);
  await until("document.querySelector('#ruSubmitStatus').textContent.startsWith('Объявление отправлено.')");
  await evaluate("document.querySelector('#ruListingClose').click()");
  await send('Page.navigate', { url: origin + '/auth/yandex/start' });
  await until("!!document.querySelector('button[value=second]')");
  await evaluate("document.querySelector('button[value=second]').click()");
  await until("location.pathname === '/' && document.readyState === 'complete'");
  await until("!!document.querySelector('.ru-contact-form') && !!document.querySelector('.ru-listing-photo')");
  await until("document.querySelector('.ru-favorite-toggle')?.textContent === 'В избранное'");
  await evaluate("document.querySelector('.ru-favorite-toggle').click()");
  await until("document.querySelector('.ru-favorite-toggle')?.getAttribute('aria-pressed') === 'true'");
  await send('Page.navigate', { url: origin + '/' });
  await until("document.querySelector('.ru-favorite-toggle')?.getAttribute('aria-pressed') === 'true'");
  await evaluate(`(() => {
    const form = document.querySelector('.ru-contact-form');
    form.elements.body.value = 'Синтетическое сообщение автору.';
    form.requestSubmit();
  })()`);
  await until("['Сообщение отправлено.', 'Сообщение ожидает проверки. Получатель увидит его после одобрения.'].includes(document.querySelector('.ru-contact-status')?.textContent)");
  const pendingMessage = await evaluate("document.querySelector('.ru-contact-status').textContent.includes('ожидает проверки')");
  await send('Page.navigate', { url: origin + '/auth/yandex/start' });
  await until("!!document.querySelector('button[value=admin]')");
  await evaluate("document.querySelector('button[value=admin]').click()");
  await until("location.pathname === '/' && document.readyState === 'complete'");
  if (pendingMessage) {
    const messageCard = "Array.from(document.querySelectorAll('.ru-moderation-card')).find(c=>Array.from(c.querySelectorAll('p')).some(p=>p.textContent==='Синтетическое сообщение автору.'))";
    await until("!!(" + messageCard + ")");
    await evaluate("Array.from((" + messageCard + ").querySelectorAll('button')).find(b=>b.textContent==='Одобрить и доставить').click()");
    await until("!(" + messageCard + ")");
  }
  const listingCard = "Array.from(document.querySelectorAll('#ruModerationQueue .ru-moderation-card')).find(c=>c.querySelector('h3')?.textContent==='Тестовый блокнот')";
  await until("!!(" + listingCard + ")?.querySelector('img')");
  await evaluate("Array.from((" + listingCard + ").querySelectorAll('button')).find(b=>b.textContent==='Одобрить фото').click()");
  await until("!!Array.from((" + listingCard + ")?.querySelectorAll('button') || []).find(b=>b.textContent==='Опубликовать')");
  await evaluate("Array.from((" + listingCard + ").querySelectorAll('button')).find(b=>b.textContent==='Опубликовать').click()");
  await until("fetch('/api/v1/listings').then(r=>r.json()).then(x=>x.listings.some(l=>l.title==='Тестовый блокнот' && !!l.photo_url))");
  await send('Page.navigate', { url: origin + '/auth/yandex/start' });
  await until("!!document.querySelector('button[value=student]')");
  await evaluate("document.querySelector('button[value=student]').click()");
  await until("location.pathname === '/' && document.readyState === 'complete' && document.querySelector('#ruListingForm')?.dataset.ruListingReady === 'true'");
  await evaluate("document.querySelector('button[data-ru-view=messages]').click()");
  await until("document.querySelector('#ruMessageList')?.textContent.includes('Синтетическое сообщение автору.')");
  await send('Page.navigate', { url: origin + '/preview/link' });
  await until("typeof document.querySelector('#login')?.onclick === 'function'");
  await evaluate("document.querySelector('#login').click()");
  await until("!document.querySelector('#step').disabled");
  await evaluate("document.querySelector('#step').click()");
  await until("!document.querySelector('#code-form').hidden");
  await evaluate("document.querySelector('#mail').click()");
  await until("document.querySelector('#status').textContent.startsWith('Тестовый код: ')");
  await evaluate(`document.querySelector('#code').value = document.querySelector('#status').textContent.split(': ')[1];
    document.querySelector('#code-form').requestSubmit()`);
  await until("!document.querySelector('#consent-form').hidden");
  await evaluate("document.querySelector('#consent').checked = true; document.querySelector('#consent-form').requestSubmit()");
  await until("!document.querySelector('#source-form').hidden");
  await evaluate("document.querySelector('#password').value = 'synthetic-only'; document.querySelector('#source-form').requestSubmit()");
  await until("!document.querySelector('#open').disabled");
  await send('Page.navigate', { url: origin + '/preview/recovery' });
  await until("!!document.querySelector('#confirm') && document.readyState === 'complete'");
  await evaluate("document.querySelector('#confirm').click()");
  await until("!document.querySelector('#request').disabled");
  await evaluate("document.querySelector('#request').click()");
  await until("document.querySelector('#status').textContent.startsWith('Номер обращения: ')");
  assert.deepEqual(errors, []);
  console.log('Mobile synthetic login, interface and API smoke passed');
} finally {
  socket?.close(); chrome.kill('SIGTERM');
  await new Promise(resolve => { if (chrome.exitCode !== null || chrome.signalCode !== null) resolve(); else chrome.once('exit', resolve); });
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
