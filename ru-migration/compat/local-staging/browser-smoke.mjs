import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Optional Chromium UI smoke against the local synthetic server only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
const executable = process.env.FAM_RU_CHROMIUM;
if (!executable) throw new Error('Set FAM_RU_CHROMIUM to a Chromium executable');
// Seasonal artwork replaces the base image without loading it. Check the
// artwork actually displayed by the first banner in either mode.
const firstBannerLoaded = `(() => {
  const slide = document.querySelector('#bannerCarousel > .hero-img');
  const image = slide?.classList.contains('has-winter-campaign')
    ? slide.querySelector('.winter-campaign img') : slide?.querySelector('img[data-base-src]');
  return !!image?.complete && image.naturalWidth > 0;
})()`;
// Run in the browser. Seeded noise produces a genuine, sizeable PNG without
// relying on personal images or external files.
async function syntheticGatewayPhoto(side) {
  const canvas = document.createElement('canvas'); canvas.width = side; canvas.height = side;
  const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(side, side);
  let state = 0x12345678;
  for (let i = 0; i < pixels.data.length; i += 4) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    pixels.data[i] = state & 255; pixels.data[i + 1] = (state >>> 8) & 255;
    pixels.data[i + 2] = (state >>> 16) & 255; pixels.data[i + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob || blob.size <= 7 * 1024 * 1024 / 4 || blob.size > 2 * 1024 * 1024)
    throw new Error('Synthetic PNG is outside the gateway regression range: ' + blob?.size);
  window.__uploadEvidence = null;
  return blob;
}
function observeGatewayUploads() {
  const originalFetch = window.fetch;
  window.fetch = function(url, options) {
    const faults = window.__syntheticResponseFaults;
    if (faults && typeof url === 'string' && options?.method === 'POST' && faults.paths.includes(url)) {
      const evidence = { path: url, uploadId: options.headers?.['x-upload-id'],
        submissionId: typeof options.body === 'string' ? JSON.parse(options.body).submission_id : undefined };
      faults.requests.push(evidence);
      return originalFetch.apply(this, arguments).then(async response => {
        evidence.status = response.status;
        if (!response.ok) evidence.error = await response.clone().text();
        if (response.ok && !faults.lost.includes(url)) {
          faults.lost.push(url);
          throw new TypeError('Synthetic response loss after server commit');
        }
        return response;
      });
    }
    if (typeof url === 'string' && url.endsWith('/media/pending')) {
      window.__uploadEvidence = { type: options?.headers?.['content-type'], size: options?.body?.size };
    }
    return originalFetch.apply(this, arguments);
  };
}
const profile = await mkdtemp(join(tmpdir(), 'famru-chromium-'));
const chromeArgs = ['--headless', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`];
if (process.env.FAM_RU_CHROMIUM_NO_SANDBOX === '1') chromeArgs.push('--no-sandbox');
const chrome = spawn(executable, [...chromeArgs, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let chromeError = '';
chrome.stderr.on('data', chunk => { chromeError = (chromeError + chunk.toString()).slice(-4000); });
chrome.on('error', error => { chromeError = error.message; });
let socket;
try {
  let pages;
  for (let i = 0; i < 300; i++) {
    if (chrome.exitCode !== null || chrome.signalCode !== null || !chrome.pid)
      throw new Error('Chromium exited before debugging started: ' + chromeError);
    try {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
      // Chromium can create the file before writing the port.
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
        const candidate = await response.json();
        if (response.ok && candidate.some(page => page.type === 'page' && page.webSocketDebuggerUrl)) {
          pages = candidate;
          break;
        }
      }
    } catch { /* The file or HTTP listener may not be ready yet. */ }
    await delay(100);
  }
  if (!pages) throw new Error('Chromium debugging endpoint did not start: ' + chromeError);
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map(), exceptions = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === 'Page.javascriptDialogOpening') {
      exceptions.push('Unexpected browser dialog: ' + message.params.type);
      socket.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: false } }));
    }
    const request = pending.get(message.id);
    if (request) { pending.delete(message.id); clearTimeout(request.timer); message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result); }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const key = ++id;
    const timer = setTimeout(() => {
      pending.delete(key);
      reject(new Error('Browser protocol timeout: ' + method));
    }, 15000);
    pending.set(key, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: key, method, params, sessionId }));
  });
  let lastTrace = '';
  const evaluate = async expression => {
    if (process.env.FAM_RU_BROWSER_TRACE === '1' && expression !== lastTrace) {
      lastTrace = expression;
      console.error('BROWSER_STEP', expression.replace(/\s+/g, ' ').slice(0, 180));
    }
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  async function until(expression) {
    for (let i = 0; i < 300; i++) { try { if (await evaluate(expression)) return; } catch (error) { if (String(error).includes('Browser protocol timeout')) throw error; } await delay(100); }
    console.error('Browser timeout diagnostics', JSON.stringify(await evaluate(`({contacts:[...document.querySelectorAll('.ru-contact-status')].map(e=>e.textContent).filter(Boolean),status:document.querySelector('#ruSubmitStatus')?.textContent, idea:document.querySelector('#ruIdeaForm [role=status]')?.textContent, syntheticFaults:window.__syntheticResponseFaults, linkStatus:document.querySelector('#status')?.textContent, moderation:document.querySelector('#ruModerationStatus')?.textContent, ready:document.readyState})`)), exceptions);
    throw new Error(`Browser condition timed out: ${expression}`);
  }
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${observeGatewayUploads.toString()})()` });
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: origin });
  await until("document.readyState === 'complete' && !!document.querySelector('#ruListingForm') && !!document.querySelector('#ruOpenMessages')");
  if (process.env.FAM_RU_BROWSER_REPLAY_ONLY === '1') {
    await send('Page.navigate', { url: origin + '/auth/yandex/start' });
    await until("!!document.querySelector('form[action=\"/local-identities\"] button')");
    await evaluate("document.querySelector('form[action=\"/local-identities\"]').requestSubmit()");
    await until("location.pathname === '/auth/yandex/start' && !!document.querySelector('button[value^=demo-]')");
    const identity = await evaluate("[...document.querySelectorAll('button[value^=demo-]')].at(-1).value");
    const selectIdentity = async value => {
      await send('Page.navigate', { url: origin + '/auth/yandex/start' });
      await until(`!!document.querySelector('button[value="${value}"]')`);
      await evaluate(`document.querySelector('button[value="${value}"]').click()`);
      await until("location.pathname === '/' && document.readyState === 'complete'");
    };
    await evaluate(`document.querySelector('button[value="${identity}"]').click()`);
    await until("!!document.querySelector('#ruProfileRequestForm')");
    await evaluate(`(() => {
      const form = document.querySelector('#ruProfileRequestForm');
      form.elements.first_name.value = 'Тестовый'; form.elements.last_name.value = 'Проверочный';
      form.elements.class_name.value = '8А'; form.requestSubmit();
    })()`);
    await until("!document.querySelector('#ruProfileRequestForm [name=email_verification_code]').parentElement.hidden");
    const code = /\d{6}/.exec(await evaluate("fetch('/local-mail').then(r=>r.text())"))?.[0];
    assert.ok(code);
    await evaluate(`document.querySelector('#ruProfileRequestForm [name=email_verification_code]').value=${JSON.stringify(code)};
      document.querySelector('#ruProfileRequestForm').requestSubmit()`);
    await until("!document.querySelector('#ruProfileRequestForm') && !![...document.querySelectorAll('h2')].find(h=>h.textContent === 'Заявка на проверке')");
    await selectIdentity('admin');
    const approval = "[...document.querySelectorAll('#ruModerationQueue article')].find(c=>c.textContent.includes('Проверочный'))";
    await until(`!!(${approval})?.querySelector('button')`);
    await evaluate(`[...(${approval}).querySelectorAll('button')].find(b=>b.textContent === 'Одобрить профиль').click()`);
    await until("fetch('/api/v1/profile-requests/review').then(r=>r.json()).then(d=>!d.requests.some(x=>x.last_name==='Проверочный'))");
    await selectIdentity(identity);
    await until("document.querySelector('#ruListingForm')?.getAttribute('data-ru-listing-ready') === 'true'");
    const marker = 'Проверка повтора ' + Array.from({ length: 10 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
    await evaluate(`window.__syntheticResponseFaults = {
      paths: ['/api/v1/media/pending', '/api/v1/listings', '/api/v1/ideas/media/pending', '/api/v1/ideas'],
      lost: [], requests: [] }; void 0`);
    await evaluate(`(async () => {
      document.querySelector('#ruCreateListing').click();
      const form = document.querySelector('#ruListingForm');
      form.elements.title.value = ${JSON.stringify(marker)};
      form.elements.description.value = 'Искусственное объявление для проверки восстановления';
      form.elements.category.value = 'Учёба';
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
      canvas.getContext('2d').fillRect(0, 0, 32, 32);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'synthetic.png', {type:'image/png'}));
      form.elements.photo.files = transfer.files; form.requestSubmit();
    })()`);
    await until("window.__syntheticResponseFaults.lost.includes('/api/v1/media/pending') && [...document.querySelectorAll('#ruListingForm button')].some(b => b.textContent === 'Повторить предыдущую отправку' && !b.hidden)");
    await evaluate("[...document.querySelectorAll('#ruListingForm button')].find(b => b.textContent === 'Повторить предыдущую отправку').click()");
    await until("window.__syntheticResponseFaults.lost.includes('/api/v1/listings') && [...document.querySelectorAll('#ruListingForm button')].some(b => b.textContent === 'Повторить предыдущую отправку' && !b.hidden)");
    await evaluate("[...document.querySelectorAll('#ruListingForm button')].find(b => b.textContent === 'Повторить предыдущую отправку').click()");
    await until("document.querySelector('#ruSubmitStatus')?.textContent.includes('отправлено')");
    await evaluate(`(async () => {
      const form = document.querySelector('#ruIdeaForm');
      form.elements.idea.value = ${JSON.stringify(marker + ' идея')};
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
      canvas.getContext('2d').fillRect(0, 0, 32, 32);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'synthetic.png', {type:'image/png'}));
      form.elements.idea_images.files = transfer.files; form.requestSubmit();
    })()`);
    await until("window.__syntheticResponseFaults.lost.includes('/api/v1/ideas/media/pending') && document.querySelector('#ruIdeaForm [role=status]')?.textContent.includes('Нет подтверждения')");
    await evaluate("[...document.querySelectorAll('#ruIdeaForm button')].find(b => b.textContent === 'Повторить предыдущую отправку').click()");
    await until("window.__syntheticResponseFaults.lost.includes('/api/v1/ideas') && document.querySelector('#ruIdeaForm [role=status]')?.textContent.includes('Нет подтверждения')");
    await evaluate("[...document.querySelectorAll('#ruIdeaForm button')].find(b => b.textContent === 'Повторить предыдущую отправку').click()");
    await until("document.querySelector('#ruIdeaForm [role=status]')?.textContent.includes('Идея отправлена')");
    const evidence = await evaluate(`(async () => {
      const listings = await (await fetch('/api/v1/me/listings')).json();
      const ideas = await (await fetch('/api/v1/me/ideas')).json();
      return {requests:window.__syntheticResponseFaults.requests,
        listings:listings.listings.filter(x => x.title === ${JSON.stringify(marker)}).length,
        ideas:ideas.ideas.filter(x => x.text === ${JSON.stringify(marker + ' идея')}).length};
    })()`);
    assert.equal(evidence.listings, 1); assert.equal(evidence.ideas, 1);
    for (const path of ['/api/v1/media/pending', '/api/v1/listings', '/api/v1/ideas/media/pending', '/api/v1/ideas']) {
      const requests = evidence.requests.filter(item => item.path === path);
      assert.equal(requests.length, 2, path);
      const field = path.endsWith('/pending') ? 'uploadId' : 'submissionId';
      assert.ok(requests[0][field], path); assert.equal(requests[0][field], requests[1][field], path);
    }
    assert.deepEqual(exceptions, []);
    console.log('LOCAL_BROWSER_REPLAY_PASS: listing and idea, lost upload and submission responses, one record each');
  } else if (process.env.FAM_RU_BROWSER_READ_ONLY === '1') {
    // Inspect an already seeded preview without creating or changing domain records.
    await send('Page.navigate', { url: origin + '/auth/yandex/start' });
    await until("!!document.querySelector('button[value=student]')");
    await evaluate("document.querySelector('button[value=student]').click()");
    await until("location.pathname === '/' && document.readyState === 'complete'");
    assert.equal(await evaluate("fetch('/api/v1/me').then(r=>r.status)"), 200);
    await until("!!document.querySelector('#ruLogout') && !document.querySelector('#ruLogout').hidden");
    assert.equal(await evaluate('document.documentElement.clientWidth'), 390);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
    await until(firstBannerLoaded);
    await evaluate("document.querySelector('#ruTabbar [data-ru-view=messages]').click()");
    await until("location.hash === '#messages' && document.querySelector('#mainContent')?.dataset.ruActiveView === 'messages'");
    await evaluate("document.querySelector('#ruTabbar [data-ru-view=favorites]').click()");
    await until("location.hash === '#favorites' && document.querySelector('#mainContent')?.dataset.ruActiveView === 'favorites'");
    await send('Page.navigate', { url: origin + '/#profile' });
    await until("location.hash === '#profile' && document.querySelector('#mainContent')?.dataset.ruActiveView === 'profile'");
    // Exercise the real DOM retry path without changing the signed-in profile.
    const profileRetry = await evaluate(`(async () => {
      const {initializeProfileSettings} = await import('/profile-settings.js');
      const doc = document.implementation.createHTMLDocument('profile retry');
      const anchor = doc.createElement('form'); anchor.id = 'ruListingForm'; doc.body.append(anchor);
      let calls = 0, signal;
      const fetchImpl = async (_url, init) => {
        if (++calls === 1) { signal = init.signal; return {ok:true, json:()=>new Promise(()=>{})}; }
        return {ok:true, json:async()=>({ok:true, profile:{id:'synthetic', person_type:'student', profile_revision:'a'.repeat(64)}})};
      };
      await initializeProfileSettings({document:doc, fetchImpl, requestTimeoutMs:20});
      const retry = doc.querySelector('#ruProfileSettings button');
      const unavailable = !!retry && signal.aborted;
      retry?.click();
      for (let i=0; i<20 && !doc.querySelector('#ruProfileSettings form'); i++)
        await new Promise(resolve=>setTimeout(resolve,10));
      return {unavailable, calls, form:!!doc.querySelector('#ruProfileSettings form')};
    })()`);
    assert.deepEqual(profileRetry, {unavailable:true, calls:2, form:true});
    // Verify private notification removal in a real DOM after an interrupted
    // identity check, without changing any account or sending any messages.
    const notificationPrivacy = await evaluate(`(async () => {
      const {initializeNotifications} = await import('/notifications.js');
      const doc = document.implementation.createHTMLDocument('notification privacy');
      for (const id of ['ruOpenNotifications','ruNotifications','ruNotificationStatus','ruNotificationList',
        'ruNotificationBadge','ruNotificationRefresh','ruNotificationMarkAll','ruNotificationClear','ruChatBadge']) {
        const el = doc.createElement('div'); el.id = id; doc.body.append(el);
      }
      doc.getElementById('ruNotifications').hidden = true;
      let offline = false;
      const response = body => ({ok:true,status:200,json:async()=>body});
      await initializeNotifications({document:doc,fetchImpl:async url => {
        if (url === '/api/v1/me') {
          if (offline) throw Error('offline');
          return response({profile:{id:'11111111-1111-4111-8111-111111111111',role:'student'}});
        }
        if (url === '/api/v1/notifications/messages') return response({messages:[{
          id:'33333333-3333-4333-8333-333333333333',sender_id:'22222222-2222-4222-8222-222222222222',
          receiver_id:'11111111-1111-4111-8111-111111111111',body:'Искусственное личное сообщение'}]});
        if (url === '/api/v1/notifications/listings') return response({listings:[]});
        if (url === '/api/v1/role-requests') return response({request:null});
        if (url === '/api/v1/notification-reads') return response({notification_keys:[]});
        throw Error('unexpected request');
      }});
      const list = doc.getElementById('ruNotificationList');
      const loaded = list.textContent.includes('Искусственное личное сообщение');
      offline = true; doc.getElementById('ruOpenNotifications').click();
      for (let i=0; i<30 && !doc.getElementById('ruNotificationStatus').textContent.includes('подтвердить сеанс'); i++)
        await new Promise(resolve=>setTimeout(resolve,10));
      return {loaded, cleared:list.children.length === 0, hidden:doc.getElementById('ruNotificationBadge').hidden};
    })()`);
    assert.deepEqual(notificationPrivacy, {loaded:true,cleared:true,hidden:true});
    await send('Page.navigate', { url: origin + '/#notifications' });
    await until("document.querySelector('#ruOpenNotifications')?.getAttribute('aria-expanded') === 'true'");
    assert.deepEqual(exceptions, []);
    console.log('LOCAL_BROWSER_READ_ONLY_PASS: mobile layout, synthetic login, messages, favorites, profile and notifications');
  } else {
  await send('Page.navigate', { url: origin + '/?auth_error=authorization_failed#board' });
  await until("document.querySelector('#ruAuthStatus')?.textContent.includes('Не удалось войти') && !new URL(location.href).searchParams.has('auth_error')");
  await send('Page.navigate', { url: origin });
  await until("document.readyState === 'complete' && !!document.querySelector('#ruListingForm')");
  // Tab URLs must survive reload and browser back/forward without exposing data.
  await evaluate("document.querySelector('#ruTabbar [data-ru-view=messages]').click()");
  await until("location.hash === '#messages' && document.querySelector('#mainContent').dataset.ruActiveView === 'messages'");
  await evaluate("document.querySelector('#ruTabbar [data-ru-view=favorites]').click()");
  await until("location.hash === '#favorites'");
  await evaluate("history.back()");
  await until("location.hash === '#messages' && document.querySelector('#mainContent').dataset.ruActiveView === 'messages'");
  await evaluate("history.forward()");
  await until("location.hash === '#favorites' && document.querySelector('#mainContent').dataset.ruActiveView === 'favorites'");
  await send('Page.navigate', { url: origin + '/#profile' });
  await until("location.hash === '#profile' && document.querySelector('#mainContent')?.dataset.ruActiveView === 'profile'");
  await send('Page.navigate', { url: origin + '/#afisha' });
  await until("location.hash === '#afisha' && document.querySelector('.cat-tile[data-ru-category=Мероприятия]')?.classList.contains('active')");
  await send('Page.navigate', { url: origin + '/#notifications' });
  await until("location.hash === '#notifications' && document.querySelector('#ruOpenNotifications')?.getAttribute('aria-expanded') === 'true'");
  await evaluate("document.querySelector('#ruTabbar [data-ru-view=messages]').click()");
  await until("document.querySelector('#ruOpenNotifications')?.getAttribute('aria-expanded') === 'false' && document.querySelector('#mainContent')?.dataset.ruActiveView === 'messages'");
  await send('Page.navigate', { url: origin });
  await until("document.readyState === 'complete' && document.querySelector('#mainContent')?.dataset.ruActiveView === 'board'");

  const contentFits = await evaluate(`(() => {
    const main = document.querySelector('#mainContent').getBoundingClientRect();
    return [...document.querySelectorAll('.cat-tile, .foryou-row')].every(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= main.top && rect.bottom <= main.bottom + 1;
    });
  })()`);
  assert.equal(contentFits, true, 'category controls must not be clipped by the main container');
  // Exercise the real viewport observer without contacting external storage.
  const archiveVisibility = await evaluate(`(async () => {
    const { mountArchivePhotos } = await import('/archive-photo-loader.js');
    const host = document.createElement('div');
    Object.assign(host.style, { position:'fixed', top:'200vh', left:'0', width:'80px', zIndex:'9999' });
    document.body.append(host);
    let requests = 0, assigned = 0, dispose;
    try {
      dispose = mountArchivePhotos({
        items:[{id:'a'.repeat(20)+'-'+'b'.repeat(64)+'.jpg'}], gallery:host,
        document:{createElement(tag) {
          const image = document.createElement(tag);
          Object.defineProperty(image, 'src', {set() { assigned++; }});
          return image;
        }},
        fetchImpl:async () => {
          requests++;
          return {ok:true,json:async()=>({ok:true,expires_in_seconds:60,
            url:'/api/v1/me/archived-event-images/'+'a'.repeat(20)+'-'+'b'.repeat(64)+'.jpg?content=1'})};
        }
      });
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      await wait(300);
      const before = requests;
      host.style.top = '10px';
      for (let i=0; i<50 && !assigned; i++) await wait(100);
      return {before, requests, assigned};
    } finally { dispose?.(); host.remove(); }
  })()`);
  assert.deepEqual(archiveVisibility, {before:0, requests:1, assigned:1});
  if (process.env.FAM_RU_BROWSER_ARCHIVE_ONLY === '1') {
    console.log('LOCAL_BROWSER_ARCHIVE_PASS: viewport loading and authenticated URL validation');
  } else {


  await until("!!navigator.serviceWorker?.controller");
  assert.equal(await evaluate("fetch('/manifest.webmanifest').then(r=>r.json()).then(m=>m.display==='standalone' && m.icons.length===2)"),true);
  const installedIcons=await evaluate(`(async()=>{
    const manifest=await (await fetch('/manifest.webmanifest')).json();
    return Promise.all(manifest.icons.map(async icon=>{
      const image=new Image();image.src=icon.src;await image.decode();
      return {sizes:icon.sizes,width:image.naturalWidth,height:image.naturalHeight};
    }));
  })()`);
  assert.deepEqual(installedIcons,[{sizes:'192x192',width:192,height:192},{sizes:'512x512',width:512,height:512}]);
  assert.equal(await evaluate("caches.open('volna-public-offline-v1').then(c=>c.keys()).then(keys=>keys.length===1 && new URL(keys[0].url).pathname==='/offline.html')"),true);
  assert.equal(await evaluate('document.documentElement.clientWidth'), 390);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true);
  assert.equal(await evaluate("document.querySelector('.logo-title')?.textContent"), 'Волна');
  await until(firstBannerLoaded);
  assert.equal(await evaluate(`document.querySelectorAll('#bannerCarousel img[data-base-src]').length`), 11);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('#bannerCarousel .has-winter-campaign img[data-base-src]'))
    .every(image => !image.hasAttribute('src'))`), true);
  await until("!!document.querySelector('#bannerCarousel .install-slide')");
  assert.equal(await evaluate("document.querySelector('#bannerCarousel').children[1]?.classList.contains('install-slide')"), true);
  await evaluate("document.querySelector('#bannerCarousel .install-open').click()");
  assert.equal(await evaluate("document.querySelector('#volnaInstall').open"), true);
  assert.equal(await evaluate(`(async()=>{const image=document.querySelector('#volnaInstall .vi-picker img');
    await image.decode();return image.naturalWidth===192 && image.naturalHeight===192;})()`),true);
  assert.equal(await evaluate("document.querySelectorAll('#volnaInstall .vi-devices button').length"), 4);
  await evaluate("document.querySelector('#volnaInstall [data-device=phone]').click()");
  assert.equal(await evaluate("document.querySelector('#volnaInstall .vi-guide ol').children.length"), 5);
  await evaluate("document.querySelector('#volnaInstall .vi-back').click(); document.querySelector('#volnaInstall form button').click()");
  assert.equal(await evaluate("document.querySelector('#volnaInstall').open"), false);
  assert.equal(await evaluate("fetch('/assets/volna-permanent.webp').then(r => r.ok)"), true);
  // Category selection should take the user to results and honor reduced motion.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const categoryScroll = await evaluate(`(() => {
    const original = Element.prototype.scrollIntoView, calls = [];
    Element.prototype.scrollIntoView = function(options) { calls.push({id:this.id, options}); };
    try {
      document.querySelector('.cat-tile[data-ru-category="Учёба"]').click();
      document.querySelector('#ruShowAllListings').click();
      return calls;
    } finally { Element.prototype.scrollIntoView = original; }
  })()`);
  assert.deepEqual(categoryScroll, [
    {id:'publicListings',options:{behavior:'instant',block:'start'}},
    {id:'publicListings',options:{behavior:'instant',block:'start'}}
  ]);
  const homeScroll = await evaluate(`(() => {
    const original = window.scrollTo, calls = [];
    window.scrollTo = options => calls.push(options);
    try {
      document.querySelector('#ruTabbar [data-ru-view=profile]').click();
      document.querySelector('a.logo[data-ru-view=board]').click();
      return {calls, selected:document.querySelector('#ruTabbar [data-ru-view=board]').getAttribute('aria-pressed')};
    } finally { window.scrollTo = original; }
  })()`);
  assert.deepEqual(homeScroll, {calls:[{top:0,behavior:'instant'},{top:0,behavior:'instant'}],selected:'true'});
  // Tab navigation presents separate screens and the header opens the chat tab.
  const screens = await evaluate(`(() => {
    const visible = id => getComputedStyle(document.getElementById(id)).display !== 'none';
    document.querySelector('#ruOpenMessages').click();
    const messages = {board:visible('boardSection'), chat:visible('ruMessages'),
      selected:document.querySelector('#ruTabbar [data-ru-view=messages]').getAttribute('aria-pressed')};
    document.querySelector('#ruTabbar [data-ru-view=favorites]').click();
    const favorites = {board:visible('boardSection'), feed:visible('ruAfishaFeed'), chat:visible('ruMessages')};
    document.querySelector('#ruTabbar [data-ru-view=profile]').click();
    const profile = {board:visible('boardSection'), feed:visible('ruAfishaFeed')};
    document.querySelector('#ruTabbar [data-ru-view=board]').click();
    return {messages,favorites,profile,board:visible('boardSection')};
  })()`);
  assert.deepEqual(screens,{messages:{board:false,chat:true,selected:'true'},
    favorites:{board:false,feed:true,chat:false},profile:{board:false,feed:false},board:true});
  await send('Emulation.setEmulatedMedia', { features: [] });
  // The original seasonal layer must stay decorative and use the mobile artwork.
  assert.equal(await evaluate("!!document.querySelector('.ru-winter-atmosphere[aria-hidden=true]')"), true);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.ru-winter-atmosphere')).pointerEvents"), 'none');
  assert.match(await evaluate("getComputedStyle(document.querySelector('.ru-winter-atmosphere')).backgroundImage"), /winter-fairytale-mobile/);
  await until("!!document.querySelector('.winter-campaign img')");
  // The active seasonal title animates once as the carousel enters its slide.
  await evaluate("document.querySelector('#ruHeroDots').children[[...document.querySelector('#bannerCarousel').children].findIndex(s => s.classList.contains('has-winter-campaign'))].click()");
  await until("!!document.querySelector('#bannerCarousel .has-winter-campaign.is-active .winter-campaign-copy strong')");
  assert.equal(await evaluate("document.querySelectorAll('#bannerCarousel .is-active').length"), 1);
  assert.match(await evaluate("getComputedStyle(document.querySelector('#bannerCarousel .has-winter-campaign.is-active .winter-campaign-copy strong')).animationName"), /famLetter/);
  assert.equal(await evaluate("document.querySelectorAll('.winter-campaign').length"), 11);
  await evaluate("document.querySelector('.winter-mode-toggle').click(); document.querySelector('[data-winter-choice=soviet]').click()");
  await until("document.querySelector('.winter-campaign img')?.src.includes('soviet-banner')");
  await evaluate("document.querySelector('.winter-mode-toggle').click(); document.querySelector('[data-winter-choice=off]').click()");
  assert.equal(await evaluate("document.querySelector('#bannerCarousel').children[1]?.classList.contains('install-slide')"), true);
  assert.equal(await evaluate("document.querySelectorAll('.winter-campaign').length"), 0);
  assert.equal(await evaluate("!!document.querySelector('.ru-winter-atmosphere')"), false);
  await evaluate("document.querySelector('.winter-mode-toggle').click(); document.querySelector('[data-winter-choice=evening]').click()");
  await until("document.querySelector('.winter-campaign img')?.src.includes('evening-banner')");
  await until("!!document.querySelector('.ru-winter-atmosphere .fam-ambient-world--evening .fam-ambient-branch')?.naturalWidth");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.fam-ambient-world')).pointerEvents"), 'none');
  await evaluate("document.querySelector('.winter-mode-toggle').click(); document.querySelector('[data-winter-choice=fairytale]').click()");
  await evaluate("document.querySelector('.winter-countdown button').click()");
  assert.equal(await evaluate("document.querySelector('.winter-countdown button').getAttribute('aria-expanded')"), 'true');
  if (process.env.FAM_RU_SCREENSHOT_PATH) {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await writeFile(process.env.FAM_RU_SCREENSHOT_PATH, Buffer.from(shot.data, 'base64'), { flag: 'wx' });
  }
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await until("document.querySelector('#ruHeroRotation')?.getAttribute('aria-pressed') === 'false'");
  await evaluate("document.querySelector('#ruHeroDots').children[[...document.querySelector('#bannerCarousel').children].findIndex(s => s.classList.contains('has-winter-campaign'))].click()");
  await until("!!document.querySelector('#bannerCarousel .has-winter-campaign.is-active .winter-campaign-copy strong')");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#bannerCarousel .has-winter-campaign.is-active .winter-campaign-copy strong')).animationName"), 'none');
  await evaluate("document.querySelector('#ruHeroDots button:first-child').click()");
  await until("document.querySelectorAll('#ruHeroDots button')[0]?.getAttribute('aria-pressed') === 'true'");
  await evaluate("document.querySelector('#ruHeroNext').click()");
  await until("document.querySelectorAll('#ruHeroDots button')[1]?.getAttribute('aria-pressed') === 'true'");
  await evaluate("document.querySelector('#ruHeroPrevious').click()");
  await until("document.querySelectorAll('#ruHeroDots button')[0]?.getAttribute('aria-pressed') === 'true'");
  await send('Emulation.setEmulatedMedia', { features: [] });
  const tabs = await evaluate(`['board','favorites'].map(view => {
    const r = document.querySelector('#ruTabbar [data-ru-view=' + view + ']').getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })`);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...tabs[0], id: 1 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...tabs[1], id: 1 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until("document.querySelector('#ruTabbar [data-ru-view=favorites]').getAttribute('aria-pressed') === 'true'");
  await evaluate("document.querySelector('#ruTabbar [data-ru-view=board]').click()");
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await until("document.querySelector('#ruLocalPreviewLink')?.getAttribute('href') === '/local-tools'");
  const previewTools = await evaluate("fetch('/local-tools').then(r => r.text()).then(s => s.includes('Тестовые сценарии') && s.includes('/local-staff'))");
  assert.equal(previewTools, true, 'local preview role and staff controls are reachable');
  await send('Page.navigate', { url: origin + '/auth/yandex/start' });
  await until("!!document.querySelector('button[value=student]')");
  await evaluate("document.querySelector('button[value=student]').click()");
  await until("location.pathname === '/' && document.readyState === 'complete'");
  const me = await evaluate("fetch('/api/v1/me').then(r => r.status)");
  assert.equal(me, 200);
  await until("!!document.querySelector('#ruLogout') && !document.querySelector('#ruLogout').hidden");
  const switchAccount = async account => {
    const ok = await evaluate(`fetch('/local-session', {method:'POST',
      body:new URLSearchParams({account:${JSON.stringify(account)}})}).then(r => r.ok)`);
    assert.equal(ok, true);
    await send('Page.navigate', { url: origin });
    await until("document.readyState === 'complete' && !!document.querySelector('#mainContent')");
  };
  // Seed the same local-only API, then exercise the rendered controls as a student.
  const seeded = await evaluate(`(async () => {
    const login = async account => {
      const r = await fetch('/local-session', {method:'POST', body:new URLSearchParams({account})});
      if (!r.ok) throw Error('login');
    };
    const post = async (path, body, method='POST') => {
      const r = await fetch(path, {method, headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
      if (!r.ok) throw Error(path + ':' + r.status);
      return r.json();
    };
    await login('admin');
    const listing = await post('/api/v1/listings', {title:'Учебный атлас', description:'Синтетический атлас для обмена', category:'Учёба'});
    await post('/api/v1/listings/' + listing.id + '/moderation', {decision:'approve'}, 'PATCH');
    const event = await post('/api/v1/listings', {title:'Встреча в библиотеке', description:'Синтетическое мероприятие',
      category:'Мероприятия', event_type:'limited', max_seats:5, event_date:'2099-12-01', event_time:'15:00'});
    await post('/api/v1/listings/' + event.id + '/moderation', {decision:'approve'}, 'PATCH');
    const poll = await post('/api/v1/pulse/polls', {question:'Что читаем вместе?', options:['Сказки','Фантастика']});
    await login('second');
    const message = await post('/api/v1/messages', {receiver_id:'11111111-1111-4111-8111-111111111111', body:'Здравствуйте, атлас свободен?'});
    if (message.status === 'pending') {
      await login('admin');
      await post('/api/v1/messages/moderation/' + message.id, {decision:'approve'}, 'PATCH');
    }
    await login('student');
    await post('/api/v1/listings/' + event.id + '/favorite', {}, 'PUT');
    return {listing:listing.id, event:event.id, poll:poll.id};
  })()`);
  assert.ok(seeded.listing && seeded.poll);
  await send('Page.navigate', { url: origin });
  await until("!!document.querySelector('#ruBoardCategoryAfisha')");
  await until("!!document.querySelector('#publicListings .ru-listing-card .ru-favorite-toggle')");
  await until("!document.querySelector('#ruChatBadge').hidden && document.querySelector('#ruChatBadge').textContent === '1'");
  // The discovery search and tiles must query the server, including pages
  // absent from the current browser view.
  await evaluate(`(() => {
    const original = window.fetch;
    window.__boardRequests = [];
    window.fetch = (...args) => { window.__boardRequests.push(String(args[0])); return original(...args); };
    const search = document.getElementById('ruSearchInput');
    search.value = 'Учебный атлас'; search.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await until("window.__boardRequests.some(url => url.includes('/api/v1/listings?') && new URL(url, location.origin).searchParams.get('q') === 'Учебный атлас')");
  await evaluate("document.querySelector('.cat-tile[data-ru-category=Учёба]').click()");
  await until("window.__boardRequests.some(url => url.includes('/api/v1/listings?') && new URL(url, location.origin).searchParams.get('category') === 'Учёба')");
  // The event tile must issue one search with the current discovery text.
  // A second click on the hidden board filter previously replaced that text.
  const eventTileRequests = await evaluate(`(async () => {
    const start = window.__boardRequests.length;
    document.querySelector('.cat-tile[data-ru-category="Мероприятия"]').click();
    await new Promise(resolve => setTimeout(resolve, 400));
    return window.__boardRequests.slice(start).filter(url => url.startsWith('/api/v1/listings'))
      .map(url => { const p = new URL(url, location.origin).searchParams; return [p.get('category'), p.get('q')]; });
  })()`);
  assert.deepEqual(eventTileRequests, [['Афиша', 'Учебный атлас']]);
  await evaluate("window.__previousBoardControls = document.querySelector('#publicListings .ru-board-controls'); document.getElementById('ruShowAllListings').click()");
  await until("document.getElementById('ruSearchInput').value === '' && !document.querySelector('.cat-tile.active')");
  await until("window.__boardRequests.includes('/api/v1/listings') && document.querySelector('#publicListings .ru-board-controls') !== window.__previousBoardControls && !!document.querySelector('#publicListings .ru-listing-card .ru-favorite-toggle')");
  await evaluate(`(() => {
    const search = document.querySelector('#publicListings input[type=search]');
    window.__previousSearch = search;
    search.focus();
    search.value = 'Учебный атлас'; search.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  assert.equal(await evaluate("[...document.querySelectorAll('#publicListings .ru-listing-card')].filter(c => !c.hidden).length"), 1);
  await until("document.activeElement === document.querySelector('#publicListings input[type=search]') && document.activeElement !== window.__previousSearch");
  await until("document.querySelector('#publicListings input[type=search]') !== document.activeElement ? false : document.querySelector('#publicListings input[type=search]').value === 'Учебный атлас'");
  await evaluate("document.querySelector('#publicListings .ru-listing-card:not([hidden]) .ru-favorite-toggle').click()");
  await until("document.querySelector('#publicListings .ru-listing-card:not([hidden]) .ru-favorite-toggle')?.getAttribute('aria-pressed') === 'true'");
  // Navigating to favorites must clear the prior search and show saved events
  // as well as ordinary listings, even when the previous query excluded them.
  await evaluate("document.querySelector('#ruTabbar button[data-ru-view=favorites]').click()");
  await until("!!document.querySelector('#publicListings .ru-listing-card:not([hidden]) .ru-favorite-toggle[aria-pressed=true]')");
  await until("[...document.querySelectorAll('#publicListings .ru-listing-card:not([hidden])[data-ru-board-event]')].some(c => c.textContent.includes('Встреча в библиотеке'))");
  assert.equal(await evaluate("document.querySelector('#publicListings input[type=search]').value"), '');
  assert.equal(await evaluate("document.getElementById('ruSearchInput').value"), '');
  assert.equal(await evaluate("window.__boardRequests.filter(u => u.startsWith('/api/v1/listings?') && new URL(u, location.origin).searchParams.get('view') === 'favorites').every(u => !new URL(u, location.origin).searchParams.has('q'))"), true);
  await evaluate(`(() => {
    const search = document.getElementById('ruSearchInput');
    search.value = 'Встреча в библиотеке'; search.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await until("document.getElementById('publicListings').getAttribute('data-ru-board-view') === 'all' && window.__boardRequests.some(url => url.includes('/api/v1/listings?') && new URL(url, location.origin).searchParams.get('q') === 'Встреча в библиотеке' && !new URL(url, location.origin).searchParams.has('view'))");
  await evaluate("document.getElementById('ruShowAllListings').click()");
  await evaluate("document.querySelector('#ruTabbar button[data-ru-view=board]').click()");
  await until("document.querySelector('#publicListings')?.getAttribute('data-ru-board-view') === 'all' && document.querySelector('#publicListings button[data-view=all]')?.getAttribute('aria-pressed') === 'true'");
  await evaluate("document.querySelector('#ruBoardCategoryAfisha').click()");
  await until("document.querySelector('#ruPulse h2')?.textContent === 'Афиша'");
  await until("!![...document.querySelectorAll('#ruPulse [data-ru-board-event]')].find(c => c.textContent.includes('Встреча в библиотеке'))");
  const eventCard = "[...document.querySelectorAll('#ruPulse [data-ru-board-event]')].find(c => c.textContent.includes('Встреча в библиотеке'))";
  await until(`!!(${eventCard})?.querySelector('.ru-event-register')`);
  await evaluate(`(${eventCard}).querySelector('.ru-event-capacity-check').click()`);
  await until(`(${eventCard})?.querySelector('.ru-listing-event-occupancy')?.textContent.includes('Свободно: 5 из 5')`).catch(async error => { console.error('Event capacity diagnostic', await evaluate(`(${eventCard})?.innerText`)); throw error; });
  await evaluate(`(${eventCard}).querySelector('.ru-event-register').click()`);
  await until(`(${eventCard})?.querySelector('.ru-event-register')?.textContent === 'Вы записаны'`);
  await evaluate(`(${eventCard}).querySelector('.ru-event-cancel').click()`);
  await until(`(${eventCard})?.querySelector('.ru-event-action-status')?.textContent === 'Запись отменена.'`);
  assert.equal(await evaluate(`(${eventCard}).querySelector('.ru-event-register').textContent`), 'Записаться');

  await until("!!document.querySelector('#bannerCarousel .hero-pulse-poll .pulse-card-overline')");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#bannerCarousel .hero-pulse-poll'), '::before').animationName"), 'famFeaturedGradient');
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#bannerCarousel .hero-pulse-poll .pulse-card')).display"), 'flex');
  assert.ok(await evaluate("!!document.querySelector('#bannerCarousel .hero-pulse-poll .pulse-option')"));
  const pollCard = `#ruPulse .ru-pulse-poll[data-poll-id="${seeded.poll}"]`;
  await until(`!!document.querySelector('${pollCard} .ru-pulse-vote')`);
  await evaluate(`[...document.querySelectorAll('${pollCard} .ru-pulse-vote')].find(b => b.textContent === 'Сказки').click()`);
  await until(`document.querySelector('${pollCard}')?.textContent.includes('Спасибо')`).catch(async error => {
    console.error('Poll vote diagnostic', await evaluate(`({card:document.querySelector('${pollCard}')?.textContent,
      pulse:document.querySelector('#ruPulse')?.textContent?.slice(0, 1200),
      status:document.querySelector('#ruPulse .ru-pulse-status')?.textContent})`));
    throw error;
  });
  assert.equal(await evaluate(`document.querySelectorAll('${pollCard}').length`), 1);
  // Accelerate only the chat polling delay in this synthetic browser session.
  await evaluate(`(() => {
    const original = window.setTimeout;
    window.restoreChatTimer = () => { window.setTimeout = original; };
    window.setTimeout = function(callback, delay, ...args) {
      if (delay !== 30000) return original.call(window, callback, delay, ...args);
      const run = () => window.chatTestPaused ? original.call(window, run, 1000) : callback(...args);
      return original.call(window, run, 1000);
    };
    document.querySelector('#ruOpenMessages').click();
  })()`);
  await until("!!document.querySelector('#ruMessageList .ru-message-dialog')");
  await evaluate("document.querySelector('#ruMessageList .ru-message-dialog').click()");
  try { await until("!!document.querySelector('.ru-message-bubble') && !document.querySelector('#ruMessageForm').hidden"); }
  catch (error) {
    console.error(await evaluate("({status:document.querySelector('#ruMessagesStatus')?.textContent, list:document.querySelector('#ruMessageList')?.textContent, formHidden:document.querySelector('#ruMessageForm')?.hidden})"));
    throw error;
  }
  assert.equal(await evaluate("[...document.querySelectorAll('.ru-message-bubble')].some(b=>b.textContent === 'Здравствуйте, атлас свободен?')"), true);
  await until("document.querySelector('#ruChatBadge').hidden");
  // A second actor uses a separate HTTP session. Changing the browser's
  // cookies here races its live conversation poll and correctly invalidates it.
  await evaluate(`(() => {
    window.chatTestPaused = true;
    document.querySelector('#ruMessageForm [name="body"]').value = 'Черновик';
  })()`);
  const actorCookie = async account => {
    const response = await fetch(origin + '/local-session', {method:'POST',
      headers:{origin}, body:new URLSearchParams({account}), redirect:'manual'});
    assert.equal(response.status,303);
    return response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  };
  const actorPost = async (path, cookie, body, method='POST') => {
    const response = await fetch(origin + path, {method,headers:{origin,cookie,'content-type':'application/json'},
      body:JSON.stringify(body)});
    assert.ok(response.ok, path + ':' + response.status);
    return response.json();
  };
  const senderCookie=await actorCookie('second');
  const message=await actorPost('/api/v1/messages',senderCookie,
    {receiver_id:'11111111-1111-4111-8111-111111111111',body:'Новое сообщение в открытом диалоге'});
  if(message.status==='pending')await actorPost('/api/v1/messages/moderation/'+message.id,
    await actorCookie('admin'),{decision:'approve'},'PATCH');
  await evaluate('window.chatTestPaused = false');
  await until("[...document.querySelectorAll('.ru-message-bubble')].some(n => n.textContent === 'Новое сообщение в открытом диалоге')");
  assert.equal(await evaluate("document.querySelector('#ruMessageForm [name=body]').value"), 'Черновик');
  await evaluate("window.restoreChatTimer()");
  await evaluate("document.querySelector('#ruMessagesBack').click()");
  await until("!!document.querySelector('#ruMessageList .ru-message-dialog')");
  await evaluate("document.querySelector('#ruOpenNotifications').click()");
  await until("!document.querySelector('#ruNotifications').hidden && !!document.querySelector('#ruNotificationStatus').textContent");
  await until("[...document.querySelectorAll('#ruNotifications button')].some(b=>b.textContent === 'Открыть объявление')");
  await evaluate("[...document.querySelectorAll('#ruNotifications button')].find(b=>b.textContent === 'Открыть объявление').click()");
  await until("document.querySelector('#ruNotifiedListingDetails')?.open === true");
  await evaluate("document.querySelector('#ruNotifiedListingDetails .listing-detail-close').click()");
  await until("!document.querySelector('#ruNotifiedListingDetails')");
  await until("!!document.querySelector('#ruNotifications .ru-notification-actions button:last-child')");
  await until("[...document.querySelectorAll('#ruNotifications button')].some(b=>b.textContent === 'Открыть чат')");
  await evaluate("[...document.querySelectorAll('#ruNotifications button')].find(b=>b.textContent === 'Открыть чат').click()");
  await until("document.querySelector('#ruNotifications').hidden && !!document.querySelector('.ru-message-bubble') && !document.querySelector('#ruMessageForm').hidden");
  await evaluate("document.querySelector('#ruOpenNotifications').click()");
  await until("!document.querySelector('#ruNotifications').hidden && !!document.querySelector('#ruNotifications .ru-message-dialog p')");
  const dismissedText = await evaluate("document.querySelector('#ruNotifications .ru-message-dialog p').textContent");
  await evaluate("document.querySelector('#ruNotifications .ru-notification-actions button:last-child').click()");
  await until(`![...document.querySelectorAll('#ruNotifications .ru-message-dialog p')].some(n => n.textContent === ${JSON.stringify(dismissedText)})`);
  await evaluate("document.querySelector('#ruNotificationRefresh').click()");
  await until("!!document.querySelector('#ruNotifications .ru-message-dialog p')");
  assert.equal(await evaluate(`[...document.querySelectorAll('#ruNotifications .ru-message-dialog p')].some(n => n.textContent === ${JSON.stringify(dismissedText)})`), false);
  await until("!!document.querySelector('#ruNotificationMarkAll')");
  if (await evaluate("!document.querySelector('#ruNotificationMarkAll').disabled")) {
    await evaluate("document.querySelector('#ruNotificationMarkAll').click()");
    await until("document.querySelector('#ruNotificationMarkAll').disabled && document.querySelector('#ruNotificationBadge').hidden");
  }
  await send('Page.navigate', { url: origin + '/local-link' });
  await until("!!document.querySelector('#login') && document.readyState === 'complete'");
  await evaluate("document.querySelector('#login').click()");
  await until("!document.querySelector('#link').disabled");
  await evaluate("document.querySelector('#link').click()");
  await until("!document.querySelector('#code-form').hidden");
  const mail = await evaluate("fetch('/local-mail').then(r => r.text())");
  const code = /\d{6}/.exec(mail)?.[0]; assert.ok(code);
  await evaluate(`document.querySelector('#code').value=${JSON.stringify(code)}; document.querySelector('#code-form').requestSubmit()`);
  await until("!document.querySelector('#consent-form').hidden");
  await evaluate("document.querySelector('#consent').checked=true; document.querySelector('#consent-form').requestSubmit()");
  await until("!document.querySelector('#source-form').hidden");
  await evaluate("document.querySelector('#password').value='synthetic-only'; document.querySelector('#source-form').requestSubmit()");
  await until("document.querySelector('#status').textContent.includes('Тестовый аккаунт связан')");
  const linkedId = await evaluate("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile.id)");
  assert.equal(linkedId, 'edededed-eded-4ded-8ded-edededed4444');
  await evaluate("fetch('/local-session', {method:'POST', body:new URLSearchParams({account:'admin'})}).then(r => r.ok)");
  await send('Page.navigate', { url: origin });
  await until("!!document.querySelector('#ruBoardCategoryAfisha') && !!document.querySelector('.ru-pulse-form')");
  // A browser history snapshot must not retain the previous school's feed or hero.
  await evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}))");
  assert.equal(await evaluate("document.querySelectorAll('#ruPulse .ru-pulse-card, #bannerCarousel .ru-pulse-generated').length"), 0);
  await evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}))");
  await until("!!document.querySelector('.ru-pulse-form') && !!document.querySelector('#ruBoardCategoryAfisha')");
  await evaluate("document.querySelector('#ruBoardCategoryAfisha').click()");
  await until("document.querySelector('#ruPulse h2')?.textContent === 'Афиша'");
  assert.equal(await evaluate("document.querySelectorAll('#ruPulse .ru-pulse-form').length"), 2);

  // Submit a real browser-generated image through the listing form. Review
  // the image separately before publishing, and verify pending media stays private.
  await switchAccount('second');
  await until("document.querySelector('#ruListingForm')?.getAttribute('data-ru-listing-ready') === 'true'");
  assert.equal(await evaluate("document.querySelector('#ruListingForm').hidden"), true);
  await evaluate("document.querySelector('#ruCreateListing').click()");
  await until("!document.querySelector('#ruListingForm').hidden");
  await evaluate(`(async () => {
    const form = document.querySelector('#ruListingForm');
    form.elements.title.value = 'Синтетическая карта';
    form.elements.description.value = 'Учебная карта для обмена';
    form.elements.category.value = 'Учёба';
    const blob = await (${syntheticGatewayPhoto.toString()})(760);
    const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'synthetic.png', {type:'image/png'}));
    form.elements.photo.files = transfer.files; form.requestSubmit();
  })()`);
  await until("document.querySelector('#ruSubmitStatus')?.textContent.includes('отправлено')");
  assert.equal(await evaluate("window.__uploadEvidence?.type"), 'image/webp');
  assert.ok(await evaluate("window.__uploadEvidence?.size <= 7 * 1024 * 1024 / 4"));
  // The profile must reflect the submission without a page reload.
  await until("[...document.querySelectorAll('#ruOwnListings h3')].some(h => h.textContent === 'Синтетическая карта')");
  const photoListing = await evaluate("fetch('/api/v1/me/listings').then(r => r.json()).then(d => d.listings.find(l => l.title === 'Синтетическая карта'))");
  assert.ok(photoListing?.id); assert.equal(photoListing.photo_status, 'pending');
  await switchAccount('student');
  assert.equal(await evaluate(`fetch('/api/v1/listings/${photoListing.id}/photo').then(r => r.status)`), 403);
  await switchAccount('admin');
  const moderationCard = "#ruModerationQueue .ru-moderation-card";
  await until(`[...document.querySelectorAll(${JSON.stringify(moderationCard)})].some(c => c.querySelector('h3')?.textContent === 'Синтетическая карта')`);
  const card = `[...document.querySelectorAll(${JSON.stringify(moderationCard)})].find(c => c.querySelector('h3')?.textContent === 'Синтетическая карта')`;
  await evaluate(`(${card})?.scrollIntoView(); if ((${card})?.querySelector('img')) (${card}).querySelector('img').loading = 'eager'`);
  try { await until(`(${card})?.querySelector('img')?.complete && (${card})?.querySelector('img')?.naturalWidth > 0`); }
  catch (error) {
    console.error('Review image diagnostic', await evaluate(`({card:!!(${card}), image:(${card})?.querySelector('img')?.getAttribute('src'), width:(${card})?.querySelector('img')?.naturalWidth})`));
    throw error;
  }
  await evaluate(`[...(${card}).querySelectorAll('button')].find(b => b.textContent === 'Одобрить фото').click()`);
  await until(`[...(${card})?.querySelectorAll('button') || []].some(b => b.textContent === 'Опубликовать')`);
  await evaluate(`[...(${card}).querySelectorAll('button')].find(b => b.textContent === 'Опубликовать').click()`);
  await until(`!(${card})`);
  await switchAccount('student');
  await until(`!!document.querySelector('img[src="/api/v1/listings/${photoListing.id}/photo"]')`);
  await evaluate(`(() => { const image = document.querySelector('img[src="/api/v1/listings/${photoListing.id}/photo"]'); image.scrollIntoView(); image.loading = 'eager'; })()`);
  await until(`document.querySelector('img[src="/api/v1/listings/${photoListing.id}/photo"]')?.naturalWidth > 0`);

  // Submit a school idea with a private image through the actual form.
  await switchAccount('second');
  await until("!!document.querySelector('#ruIdeaForm') && !document.querySelector('#ruIdeaHistory').hidden");
  await evaluate(`(async () => {
    const form = document.querySelector('#ruIdeaForm');
    form.elements.idea.value = 'Школьный обмен настольными играми';
    const blob = await (${syntheticGatewayPhoto.toString()})(760);
    const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'idea.png', {type:'image/png'}));
    form.elements.idea_images.files = transfer.files; form.requestSubmit();
  })()`);
  await until("document.querySelector('#ruIdeaHistory .ru-idea-history-text')?.textContent === 'Школьный обмен настольными играми'");
  assert.equal(await evaluate("window.__uploadEvidence?.type"), 'image/webp');
  assert.ok(await evaluate("window.__uploadEvidence?.size <= 7 * 1024 * 1024 / 4"));
  const idea = await evaluate("fetch('/api/v1/me/ideas').then(r => r.json()).then(d => d.ideas.find(i => i.text === 'Школьный обмен настольными играми'))");
  assert.ok(idea?.id); assert.equal(idea.image_status, 'pending');
  await switchAccount('student');
  assert.equal(await evaluate(`fetch('/api/v1/ideas/${idea.id}/images/0').then(r => r.status)`), 404);
  await switchAccount('admin');
  const ideaCard = `[...document.querySelectorAll('#ruModerationQueue article')].find(c => c.textContent.includes('Школьный обмен настольными играми'))`;
  await until(`!!(${ideaCard})?.querySelector('img')`);
  await evaluate(`(${ideaCard}).scrollIntoView(); (${ideaCard}).querySelector('img').loading = 'eager'`);
  await until(`(${ideaCard})?.querySelector('img')?.naturalWidth > 0`);
  await evaluate(`[...(${ideaCard}).querySelectorAll('button')].find(b => b.textContent === 'Одобрить текст').click()`);
  await until(`(${ideaCard})?.textContent.includes('Текст одобрен школой.')`);
  await evaluate(`[...(${ideaCard}).querySelectorAll('button')].find(b => b.textContent === 'Одобрить фото').click()`);
  await until(`(${ideaCard})?.textContent.includes('Фото одобрены')`);
  // The council uses the rendered workflow controls after school approval.
  await switchAccount('council');
  const workflowCard = "[...document.querySelectorAll('#ruModerationQueue article')].find(c => c.textContent.includes('Школьный обмен настольными играми') && c.textContent.includes('Статус:'))";
  await until(`!!(${workflowCard})?.querySelector('button')`);
  assert.equal(await evaluate(`[...(${workflowCard}).querySelectorAll('button')].some(b => b.textContent === 'Одобрить текст')`), false);
  await evaluate(`[...(${workflowCard}).querySelectorAll('button')].find(b => b.textContent === 'Взять в работу').click()`);
  await until(`(${workflowCard})?.textContent.includes('Статус: В работе')`);
  await evaluate(`[...(${workflowCard}).querySelectorAll('button')].find(b => b.textContent === 'Отметить выполненной').click()`);
  await until(`(${workflowCard})?.textContent.includes('Статус: Выполнена')`);
  await evaluate("[...document.querySelectorAll('#ruModerationQueue .ru-moderation-actions button')].find(b => b.textContent === 'Выполненные').click()");
  await until("document.querySelector('#ruModerationQueue .ru-idea-workflow-folder:not([hidden]) article')?.textContent.includes('Школьный обмен настольными играми')");
  await evaluate("[...document.querySelectorAll('#ruModerationQueue .ru-moderation-actions button')].find(b => b.textContent === 'Все').click()");
  await until("document.querySelector('#ruModerationQueue .ru-idea-workflow-folder')?.hidden === true");

  await switchAccount('second');
  await until("document.querySelector('#ruIdeaHistory .ru-idea-history-status')?.textContent === 'Выполнено'");
  await evaluate("[...document.querySelectorAll('#ruIdeaHistory button')].find(b => b.textContent === 'Обновить статус идей').click()");
  await until("document.querySelector('#ruIdeaHistory .ru-idea-history-text')?.textContent === 'Школьный обмен настольными играми'");

  // A new identity must complete email verification and school approval.
  await switchAccount('new');
  await until("!!document.querySelector('#ruProfileRequestForm')");
  assert.equal(await evaluate(`(() => {
    const form = document.querySelector('#ruProfileRequestForm');
    return !!form.closest('#ruProfileOnboarding') && !form.closest('dialog') && form.getClientRects().length > 0;
  })()`), true, 'new users must be able to see the profile request outside the closed listing dialog');
  // Hidden fields must not prevent a parent or staff member from submitting.
  const participantFields = await evaluate(`(() => {
    const form = document.querySelector('#ruProfileRequestForm');
    const {person_type: type, class_name: cls, staff_position: position, first_name: first, last_name: last} = form.elements;
    first.value = 'Тест'; last.value = 'Участник'; cls.value = 'неверный класс';
    type.value = 'parent'; type.dispatchEvent(new Event('change'));
    const parent = {classDisabled:cls.disabled, staffDisabled:position.disabled, valid:form.checkValidity()};
    type.value = 'school_staff'; type.dispatchEvent(new Event('change'));
    const staffRequired = !form.checkValidity() && !position.disabled && position.required;
    position.value = 'Учитель';
    const staffValid = form.checkValidity();
    type.value = 'student'; type.dispatchEvent(new Event('change'));
    const student = {classDisabled:cls.disabled, staffDisabled:position.disabled, valid:form.checkValidity()};
    cls.value = ''; first.value = ''; last.value = ''; position.value = '';
    return {parent, staffRequired, staffValid, student};
  })()`);
  assert.deepEqual(participantFields, {
    parent:{classDisabled:true,staffDisabled:true,valid:true}, staffRequired:true, staffValid:true,
    student:{classDisabled:false,staffDisabled:true,valid:false},
  });
  assert.equal(await evaluate("fetch('/api/v1/me').then(r => r.status)"), 403);
  await evaluate(`(() => {
    const form = document.querySelector('#ruProfileRequestForm');
    form.elements.first_name.value = 'Тестовый'; form.elements.last_name.value = 'Участник';
    form.elements.class_name.value = '8А'; form.requestSubmit();
  })()`);
  await until("!document.querySelector('#ruProfileRequestForm [name=email_verification_code]').parentElement.hidden");
  const registrationMail = await evaluate("fetch('/local-mail').then(r => r.text())");
  const registrationCode = /\d{6}/.exec(registrationMail)?.[0]; assert.ok(registrationCode);
  await evaluate("document.querySelector('#ruProfileRequestForm [name=email_verification_code]').value='000000'; document.querySelector('#ruProfileRequestForm').requestSubmit()");
  await until("document.querySelector('#ruProfileRequestForm [role=status]')?.textContent.includes('Код не подошёл')");
  await evaluate(`document.querySelector('#ruProfileRequestForm [name=email_verification_code]').value=${JSON.stringify(registrationCode)};
    document.querySelector('#ruProfileRequestForm').requestSubmit()`);
  await until("!document.querySelector('#ruProfileRequestForm') && !![...document.querySelectorAll('h2')].find(h => h.textContent === 'Заявка на проверке')");
  assert.equal(await evaluate("fetch('/api/v1/me').then(r => r.status)"), 403, 'pending request cannot access a profile');
  await switchAccount('admin');
  await until("[...document.querySelectorAll('#ruModerationQueue button')].some(b => b.textContent === 'Одобрить профиль')");
  await evaluate("[...document.querySelectorAll('#ruModerationQueue button')].find(b => b.textContent === 'Одобрить профиль').click()");
  await until("fetch('/api/v1/profile-requests/review').then(r => r.json()).then(d => d.requests.length === 0)");
  await switchAccount('new');
  await until("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile?.first_name === 'Тестовый')");
  const registered = await evaluate("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile)");
  assert.equal(registered.role, 'student'); assert.equal(registered.class_name, '8А');
  // Verify the complete school-role request through the rendered forms and
  // independent administrator review, without changing any real identity.
  const roleSection = "document.querySelector('[aria-label=\"Заявка на роль школьного Совета\"]')";
  await until(`!!(${roleSection})?.querySelector('button')`).catch(async error => { console.error('Role section missing'); throw error; });
  const roleState = await evaluate("fetch('/api/v1/role-requests').then(r => r.json())");
  if (!roleState.email_verified) {
    await until(`(${roleSection})?.textContent.includes('подтвердите почту Яндекс ID') && ![...(${roleSection}).querySelectorAll('button')].find(b => b.textContent === 'Отправить код на почту Яндекс ID').disabled`);
    await evaluate(`[...(${roleSection}).querySelectorAll('button')].find(b => b.textContent === 'Отправить код на почту Яндекс ID').click()`);
    await until(`!(${roleSection}).querySelector('input[name=email_verification_code]').form.hidden`);
    const roleMail = await evaluate("fetch('/local-mail').then(r => r.text())");
    const roleCode = /\d{6}/.exec(roleMail)?.[0]; assert.ok(roleCode);
    await evaluate(`(() => { const input = (${roleSection}).querySelector('input[name=email_verification_code]'); input.value = ${JSON.stringify(roleCode)}; input.form.requestSubmit(); })()`);
  }
  await until(`!(${roleSection}).querySelector('select').form.hidden`);
  await evaluate(`(${roleSection}).querySelector('select').form.requestSubmit()`);
  await until(`(${roleSection}).textContent.includes('ожидает решения')`);
  assert.equal(await evaluate("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile.role)"), 'student');
  await switchAccount('admin');
  const roleCard = "[...document.querySelectorAll('#ruModerationQueue article')].find(c => c.textContent.includes('Запрос: Участник Ученического совета'))";
  await until(`!!(${roleCard})?.querySelector('button')`);
  await evaluate(`[...(${roleCard}).querySelectorAll('button')].find(b => b.textContent === 'Начать рассмотрение').click()`);
  await until(`[...(${roleCard})?.querySelectorAll('button') || []].some(b => b.textContent === 'Одобрить роль')`);
  await evaluate(`[...(${roleCard}).querySelectorAll('button')].find(b => b.textContent === 'Одобрить роль').click()`);
  await until(`!(${roleCard})`);
  const roleAudit = await evaluate("fetch('/api/v1/school/admin/overview').then(r => r.json()).then(d => d.audit.find(a => a.action === 'role_granted'))");
  assert.equal(roleAudit?.assigned_role, 'council_member');
  assert.match(roleAudit?.request_id || '', /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  await until("document.querySelector('#ruModerationQueue')?.textContent.includes('Назначена школьная роль')");
  await switchAccount('new');
  await until("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile?.role === 'council_member')");
  // A profile photo remains private until a school reviewer approves it.
  await switchAccount('new');
  await until("!!document.querySelector('#ruAvatarWorkflow form')");
  await evaluate(`(async () => {
    const form = document.querySelector('#ruAvatarWorkflow form');
    const blob = await (${syntheticGatewayPhoto.toString()})(760);
    const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'avatar.png', {type:'image/png'}));
    form.elements.avatar.files = transfer.files; form.requestSubmit();
  })()`);
  await until("document.querySelector('#ruAvatarWorkflow [role=status]')?.textContent.includes('Фото отправлено')");
  assert.equal(await evaluate("window.__uploadEvidence?.type"), 'image/webp');
  assert.ok(await evaluate("window.__uploadEvidence?.size <= 7 * 1024 * 1024 / 4"));
  assert.equal(await evaluate("fetch('/api/v1/me').then(r => r.json()).then(d => !!d.profile.avatar_url)"), false);
  const avatarOwner = await evaluate("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile.id)");
  await switchAccount('admin');
  const review = await evaluate(`fetch('/api/v1/avatars/moderation').then(r => r.json()).then(d => d.requests.find(x => x.user_id === ${JSON.stringify(avatarOwner)}))`);
  assert.ok(review?.id, 'the new account has a pending review');
  const avatarCard = `[...document.querySelectorAll('#ruAvatarReviewQueue .ru-avatar-review-list article')].find(c => c.querySelector('img')?.getAttribute('src') === ${JSON.stringify(review.photo_url)})`;
  await until(`!!(${avatarCard})`);
  await evaluate(`(() => { const image = (${avatarCard}).querySelector('img'); image.loading = 'eager'; image.scrollIntoView(); })()`);
  await until(`(${avatarCard})?.querySelector('img')?.naturalWidth > 0`);
  await evaluate(`(${avatarCard}).querySelector('button').click()`);
  await until(`!(${avatarCard})`);
  await switchAccount('new');
  await until("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile?.avatar_url?.startsWith('/api/v1/avatars/'))");
  const avatarUrl = await evaluate("fetch('/api/v1/me').then(r => r.json()).then(d => d.profile.avatar_url)");
  assert.equal(await evaluate(`fetch(${JSON.stringify(avatarUrl)}).then(r => r.status)`), 200);
  await switchAccount('second');
  assert.notEqual(await evaluate(`fetch(${JSON.stringify(avatarUrl)}).then(r => r.status)`), 200);
  // Exercise the administrator's real restriction form with the local mailbox.
  const promptAdapter = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const original = window.fetch.bind(window); let code = '';
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (args[0] === '/api/v1/me/step-up/email') {
        const result = await response.clone().json().catch(() => ({}));
        (window.stepUpDiagnostics ||= []).push({action:JSON.parse(args[1]?.body || '{}').action, status:response.status, error:result.error, retry:result.retry_after_seconds});
      }
      if (args[0] === '/api/v1/me/step-up/email' && JSON.parse(args[1]?.body || '{}').action === 'send' && response.ok) {
        code = (await (await original('/local-mail')).text()).match(/\\d{6}/)?.[0] || '';
      }
      return response;
    };
    window.prompt = message => message.includes('УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ') ? 'УДАЛИТЬ ОБЪЯВЛЕНИЕ ШКОЛЫ' : code;
    window.confirm = () => true;
  })()` });
  await switchAccount('admin');
  await until("!!document.querySelector('.ru-suspension-form')");
  await evaluate(`(() => {
    const form = document.querySelector('.ru-suspension-form');
    form.querySelector('select').value = '22222222-2222-4222-8222-222222222222';
    form.querySelector('textarea').value = 'Синтетическая проверка ограничения';
    [...form.querySelectorAll('button')].find(b => b.textContent === 'Установить ограничение').click();
  })()`);
  const suspensionCard = "[...document.querySelectorAll('#ruModerationQueue article')].find(c => c.textContent.includes('22222222-2222-4222-8222-222222222222'))";
  await until(`!!(${suspensionCard})?.querySelector('button')`);
  await switchAccount('second');
  await until("document.body.textContent.includes('Для аккаунта действует временное ограничение')");
  assert.equal(await evaluate(`fetch('/api/v1/me', {method:'PATCH', headers:{'content-type':'application/json'},
    body:JSON.stringify({first_name:'Тест',last_name:'Ученик',person_type:'student',class_name:'8А',staff_position:''})}).then(r => r.status)`), 403);
  await switchAccount('admin');
  await until(`!!(${suspensionCard})?.querySelector('button')`);
  await evaluate(`(${suspensionCard}).querySelector('button').click()`);
  // Switching accounts creates a new login session. If the preceding
  // confirmation was recent, the real send quota requires a cooldown.
  await until(`!(${suspensionCard}) || window.stepUpDiagnostics?.at(-1)?.error === 'email_send_cooldown'`);
  const cooldown = await evaluate("window.stepUpDiagnostics?.at(-1)");
  if (cooldown?.error === 'email_send_cooldown') {
    assert.ok(Number.isInteger(cooldown.retry) && cooldown.retry > 0 && cooldown.retry <= 60);
    await delay((cooldown.retry + 1) * 1000);
    await evaluate(`(${suspensionCard}).querySelector('button').click()`);
  }
  await until(`!(${suspensionCard})`);
  const disposableListing = await evaluate(`fetch('/api/v1/listings', {method:'POST',
    headers:{'content-type':'application/json'}, body:JSON.stringify({title:'Проверка удаления объявления',
      description:'Синтетическое объявление для проверки', category:'Учёба'})}).then(r => r.json()).then(d => d.id)`);
  assert.ok(disposableListing);
  await switchAccount('admin');
  const listingCard = "[...document.querySelectorAll('.ru-school-account-card')].find(c => c.textContent.includes('Проверка удаления объявления'))";
  await until(`!!(${listingCard})?.querySelector('button')`);
  await evaluate(`(${listingCard}).querySelector('button').click()`);
  await until("document.querySelector('#ruModerationStatus')?.textContent.includes('Объявление удалено')");
  assert.equal(await evaluate(`fetch('/api/v1/school/admin/overview').then(r => r.json())
    .then(d => d.listings.some(x => x.id === ${JSON.stringify(disposableListing)}))`), false);
  const ownListing = await evaluate(`fetch('/api/v1/listings', {method:'POST',
    headers:{'content-type':'application/json'}, body:JSON.stringify({title:'Собственное объявление администратора',
      description:'Синтетическая проверка владельца', category:'Учёба'})}).then(r => r.json()).then(d => d.id)`);
  assert.ok(ownListing);
  await switchAccount('admin');
  const ownCard = "[...document.querySelectorAll('.ru-own-listing')].find(c => c.textContent.includes('Собственное объявление администратора'))";
  await until(`!!(${ownCard})?.querySelector('button')`);
  await evaluate(`(${ownCard}).querySelector('button').click()`);
  await until(`(${ownCard})?.textContent.includes('Объявление удалено')`);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: promptAdapter.identifier });
  await switchAccount('second');
  await until("fetch('/api/v1/me/suspension').then(r => r.json()).then(d => d.suspended === false)");
  // Two listings from the same author must remain separate through YDB, UI and replies.
  const scoped = await evaluate(`(async () => {
    const login = async account => {
      const r = await fetch('/local-session', {method:'POST', body:new URLSearchParams({account})});
      if (!r.ok) throw Error('login');
    };
    const post = async (path, body, method='POST') => {
      const r = await fetch(path, {method, headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
      if (!r.ok) throw Error(path + ':' + r.status);
      return r.json();
    };
    for (const [id, body] of [[${JSON.stringify(seeded.listing)}, 'Первое объявление теста'],
                               [${JSON.stringify(seeded.event)}, 'Второе объявление теста']]) {
      await login('second');
      const message = await post('/api/v1/listings/' + id + '/contact', {body});
      if (message.status === 'pending') {
        await login('admin');
        await post('/api/v1/messages/moderation/' + message.id, {decision:'approve'}, 'PATCH');
      }
    }
    await login('second');
    const peer = '33333333-3333-4333-8333-333333333333';
    const get = async id => (await fetch('/api/v1/messages?peer=' + peer + '&listing=' + id)).json();
    return [await get(${JSON.stringify(seeded.listing)}), await get(${JSON.stringify(seeded.event)}), await get('none')];
  })()`);
  assert.ok(scoped[0].messages.some(m => m.body === 'Первое объявление теста'));
  assert.ok(scoped[1].messages.some(m => m.body === 'Второе объявление теста'));
  assert.ok(scoped[0].messages.every(m => m.listing_id === seeded.listing));
  assert.ok(scoped[1].messages.every(m => m.listing_id === seeded.event));
  assert.ok(scoped[2].messages.every(m => !m.listing_id));
  // Refresh the browser identity after the scoped API checks above.
  await send('Page.navigate',{url:origin});
  await until("document.readyState === 'complete' && !!document.querySelector('#ruTabbar [data-ru-view=board]')");
  await evaluate("document.querySelector('#ruTabbar [data-ru-view=board]').click()");
  const contactCard = "[...document.querySelectorAll('.ru-listing-card')].find(c => c.textContent.includes('Учебный атлас'))";
  await until(`!!(${contactCard})?.querySelector('.ru-contact-form')`);
  await evaluate(`(() => { const form = (${contactCard}).querySelector('.ru-contact-form');
    form.querySelector('textarea').value = 'Вопрос из карточки объявления'; form.requestSubmit(); })()`);
  await until(`!!(${contactCard})?.querySelector('.ru-contact-open:not([hidden])')`);
  await evaluate(`(${contactCard}).querySelector('.ru-contact-open').click()`);
  await until("document.querySelector('#ruMessagesStatus').textContent.includes('ожидает проверки')");
  await evaluate("document.querySelector('#ruPendingMessages').click()");
  await until("document.querySelector('#ruMessageList').textContent.includes('Вопрос из карточки объявления')");
  const privacy = await evaluate(`(async () => {
    const login = async account => {
      const r = await fetch('/local-session', {method:'POST', body:new URLSearchParams({account})});
      if (!r.ok) throw Error('login');
    };
    const own = await (await fetch('/api/v1/messages/pending')).json();
    const id = own.messages.find(m => m.body === 'Вопрос из карточки объявления')?.id;
    if (!id) throw Error('pending message missing');
    await login('admin');
    const other = await (await fetch('/api/v1/messages/pending')).json();
    const decision = await fetch('/api/v1/messages/moderation/' + id, {method:'PATCH',
      headers:{'content-type':'application/json'}, body:JSON.stringify({decision:'reject'})});
    if (!decision.ok) throw Error('reject failed: ' + decision.status);
    const otherResults = await (await fetch('/api/v1/messages/review-results')).json();
    await login('second');
    return {visible:other.messages.some(m => m.body === 'Вопрос из карточки объявления'),
      resultVisible:otherResults.results.some(r => r.message_id === id), id};
  })()`);
  assert.equal(privacy.visible, false, 'pending text is visible only to its sender');
  assert.equal(privacy.resultVisible, false, 'review outcome is visible only to its sender');
  await evaluate("[...document.querySelectorAll('#ruMessageList button')].find(b=>b.textContent === 'Результаты проверки').click()");
  await until(`document.querySelector('#ruMessageList').textContent.includes(${JSON.stringify(privacy.id)})`);
  await evaluate("document.querySelector('#ruMessagesBack').click()");
  await evaluate("document.querySelector('#ruOpenMessages').click()");
  await until("[...document.querySelectorAll('#ruMessageList button')].some(b=>b.textContent.includes('Первое объявление теста'))");
  await until("[...document.querySelectorAll('#ruMessageList button')].some(b=>b.textContent.includes('Второе объявление теста'))");
  // Only the verified disposable staging database is used for this older-poll fixture.
  const { Driver } = await import('@ydbjs/core');
  const { query } = await import('@ydbjs/query');
  const { randomUUID } = await import('node:crypto');
  const { ydbPort } = await import('./staging-config.mjs');
  const pollDriver = new Driver(`grpc://127.0.0.1:${ydbPort}/local`, { 'ydb.sdk.enable_discovery': false });
  try {
    await pollDriver.ready();
    const client = query(pollDriver);
    for (let i = 0; i < 4; i++) {
      const statement = client`INSERT INTO fam_school_polls (poll_id, school_id, author_id, question, options_json, closes_at, created_at)
        VALUES (${randomUUID()}, 'synthetic-staging-school', '33333333-3333-4333-8333-333333333333',
          ${'Старый тестовый опрос ' + i}, '["Да","Нет"]', Unwrap(CurrentUtcTimestamp() + Interval('P7D')),
          Unwrap(CAST('2026-01-01T00:00:00Z' AS Timestamp))); `;
      statement.on('error', () => {}); await statement;
    }
  } finally { await pollDriver.close(); }
  await send('Page.navigate', { url: origin });
  await until("!![...document.querySelectorAll('#ruPulse button')].find(b=>b.textContent==='Показать предыдущие опросы')");
  await evaluate("[...document.querySelectorAll('#ruPulse button')].find(b=>b.textContent==='Показать предыдущие опросы').click()");
  await until("!!document.querySelector('#ruPulse .ru-pulse-poll-page .ru-pulse-vote')");
  await evaluate("document.querySelector('#ruPulse .ru-pulse-poll-page .ru-pulse-vote').click()");
  await until("document.querySelector('#ruPulse .ru-pulse-poll-page')?.textContent.includes('Спасибо!')");
  assert.deepEqual(exceptions, []);
  // Two real tabs share cookies. Signing out in one must clear the other
  // tab's private view without waiting for its periodic refresh.
  await send('Page.navigate', { url: origin });
  await until("document.readyState === 'complete' && document.querySelector('#ruLogout')?.hidden === false");
  const secondTarget = await send('Target.createTarget', { url: origin });
  const secondTab = await send('Target.attachToTarget', { targetId: secondTarget.targetId, flatten: true });
  const inSecondTab = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, secondTab.sessionId);
    if (result.exceptionDetails) throw new Error('Second tab evaluation failed');
    return result.result.value;
  };
  const waitSecond = async expression => {
    for (let i = 0; i < 150; i++) {
      try { if (await inSecondTab(expression)) return; } catch { /* navigation may replace the context */ }
      await delay(100);
    }
    throw new Error('Second tab condition timed out');
  };
  await waitSecond("document.readyState === 'complete' && document.querySelector('#ruLogout')?.hidden === false");
  await inSecondTab("window.__beforeSessionEnd = true");
  await evaluate("document.querySelector('#ruLogout').click()");
  await waitSecond("document.readyState === 'complete' && !window.__beforeSessionEnd && fetch('/api/v1/me').then(r => r.status === 401)");
  await send('Target.closeTarget', { targetId: secondTarget.targetId });
  // Chromium applies network emulation per target, including the worker.
  const targets=await send('Target.getTargets');
  const worker=targets.targetInfos.find(t=>t.type==='service_worker'&&t.url===origin+'/sw.js');
  assert.ok(worker,'active service worker target required');
  const attached=await send('Target.attachToTarget',{targetId:worker.targetId,flatten:true});
  await send('Network.enable',{},attached.sessionId);
  await send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0},attached.sessionId);
  await send('Network.enable');
  await send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await send('Page.navigate',{url:origin+'/'});
  await until("document.body?.textContent.includes('Нет подключения')");
  await send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  console.log('LOCAL_BROWSER_SMOKE_PASS: mobile navigation, polls, messages, notifications, account linking, registration, role review, private avatars, suspension and lifting, photos and ideas');
  }
  }
} finally {
  socket?.close();
  if (chrome.exitCode === null && chrome.signalCode === null && chrome.pid) { chrome.kill(); await new Promise(resolve => chrome.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
}
