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
import { createServer as httpServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { interfaceSourceEntries } from '../../compat/audit-interface-source.mjs';

const root = process.env.FAM_RU_REFERENCE_ROOT || fileURLToPath(new URL('../../../', import.meta.url));
const revision = process.env.FAM_RU_REFERENCE_REVISION;
if (!/^[a-f0-9]{40}$/.test(revision || '')) throw Error('Explicit source revision required');
const git = args => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore','pipe','pipe'] });
const allowed = new Set(interfaceSourceEntries().map(entry => entry.source).filter(name => /\.(css|png|jpe?g|webp|svg|ico)$/i.test(name)));
const sourceHtml = git(['show', revision + ':index.html']).toString('utf8')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
  // renderHero() normally fills these elements. Reproduce its static first
  // slide and dots without executing the source site's network-capable scripts.
  .replace('<div class="hero" id="bannerCarousel"></div>',
    '<div class="hero" id="bannerCarousel"><div class="hero-slide hero-img"><img src="/volna-banner-01.jpg" width="1200" height="675" alt=""></div></div>')
  .replace('<div class="hero-dots" id="heroDots"></div>',
    '<div class="hero-dots" id="heroDots">' + '<button class="hero-dot active"></button>'
      + '<button class="hero-dot"></button>'.repeat(10) + '</div>')
  .replace('<body>', '<body class="fam-winter-active fam-holiday-enabled fam-holiday--fairytale">')
  .replace('<div class="header-actions">', '<div class="header-actions"><button class="fam-holiday-mode-toggle" aria-label="Выбрать зимний режим"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2 3.8 16.8M12 2.5l-2 2m2-2 2 2m-2 17 2-2m-2 2-2-2-2-2-2"/></svg></button>')
  .replace('class="button button-primary button-small hidden" id="authBtn"', 'class="button button-primary button-small" id="authBtn"');
const reference = httpServer((req, res) => {
  const name = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  res.setHeader('content-security-policy', "default-src 'self' data:; script-src 'none'; style-src 'self' 'unsafe-inline'; object-src 'none'; connect-src 'none'");
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
  if (!name) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(sourceHtml); }
  if (!allowed.has(name)) { res.writeHead(404); return res.end(); }
  try {
    const bytes = git(['show', revision + ':' + name]);
    const ext = name.split('.').at(-1).toLowerCase();
    res.writeHead(200, { 'content-type': ({css:'text/css', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', svg:'image/svg+xml', ico:'image/x-icon'})[ext] });
    res.end(bytes);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => reference.listen(0, '127.0.0.1', resolve));
const referenceOrigin = 'http://127.0.0.1:' + reference.address().port;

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
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (task) { pending.delete(msg.id); clearTimeout(task.timer); msg.error ? task.reject(Error(msg.error.message)) : task.resolve(msg.result); }
    if (msg.method === 'Fetch.requestPaused') {
      const url = new URL(msg.params.request.url);
      const local = [origin, referenceOrigin].includes(url.origin);
      void send(local ? 'Fetch.continueRequest' : 'Fetch.failRequest',
        { requestId: msg.params.requestId, ...(local ? {} : { errorReason: 'BlockedByClient' }) })
        .catch(e => {
          // Navigation can cancel a paused request before Chromium receives
          // the continuation. An invalid ID means it is already gone.
          if (e.message !== 'Invalid InterceptionId.') errors.push(e.message);
        });
    }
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
    throw Error('Browser condition failed: ' + expression + ' ' + errors.join(','));
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    { const RealDate = Date, fixed = RealDate.parse('2026-12-28T12:00:00Z');
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [fixed])); }
        static now() { return fixed; }
      };
    }` });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Fetch.enable', { handleAuthRequests: true });
  const control = selector => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el, '::before');
    return { width: Math.round(rect.width), height: Math.round(rect.height),
      artwork: style.backgroundImage, iconVisible: getComputedStyle(el.querySelector('svg')).display !== 'none' };
  })()`;
  // Freeze decorative motion before measuring either document. Otherwise the
  // header's entrance animation can produce transient negative coordinates.
  const settle = async () => evaluate(`(async () => {
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}';
    document.head.append(style); window.scrollTo(0,0);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`);
  const layout = () => `(() => {
    const selectors = ['.header','.header-inner','.logo','.icon-round','.search-pill','.cat-tiles','.cat-tile','.tabbar','#bannerCarousel'];
    return Object.fromEntries(selectors.map(selector => {
      const el = document.querySelector(selector);
      if (!el) return [selector, null];
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return [selector, { x:Math.round(rect.x), y:Math.round(rect.y), width:Math.round(rect.width),
        height:Math.round(rect.height), display:style.display, radius:style.borderRadius }];
    }));
  })()`;
  const report = [];
  for (const width of [390, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await send('Page.navigate', { url: referenceOrigin + '/' });
    await until(`location.origin === ${JSON.stringify(referenceOrigin)} && document.readyState === 'complete' && !!document.querySelector('.fam-holiday-mode-toggle')`);
    await settle();
    const source = await evaluate(control('.fam-holiday-mode-toggle'));
    const sourceLayout = await evaluate(layout());
    await send('Page.navigate', { url: origin + '/' });
    await until(`location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete' && !!document.querySelector('.winter-mode-toggle')`);
    await settle();
    const target = await evaluate(control('.winter-mode-toggle'));
    const targetLayout = await evaluate(layout());
    const state = await evaluate(`({body:document.body.className, mode:document.body.dataset.winterMode, scroll:scrollY, logo:getComputedStyle(document.querySelector('.logo-mark')).width, campaign:!!document.querySelector('.winter-campaign')})`);
    // Compare the stable shell only. The source scripts are disabled, so the
    // dynamically inserted countdown and feed are outside this comparison.
    for (const selector of ['.header', '.logo', '#bannerCarousel']) {
      assert.ok(sourceLayout[selector] && targetLayout[selector], selector);
      for (const dimension of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(sourceLayout[selector][dimension] - targetLayout[selector][dimension]) <= 2,
          width + ' ' + selector + ' ' + dimension);
      }
    }
    for (const selector of ['.cat-tile', '.tabbar'])
      assert.equal(targetLayout[selector].radius, sourceLayout[selector].radius, selector + ' radius');
    assert.equal(source.width, 40); assert.equal(source.height, 40);
    assert.equal(target.width, source.width); assert.equal(target.height, source.height);
    assert.match(source.artwork, /ice\.png/);
    assert.match(target.artwork, /volna-winter-control-ice\.png/);
    assert.equal(source.iconVisible, false); assert.equal(target.iconVisible, false);
    await evaluate("document.querySelector('.winter-mode-toggle').click()");
    await until("!document.querySelector('.winter-mode-panel').hidden");
    report.push({ width, control: [target.width, target.height], artwork: 'pinned source crystal', state, sourceLayout, targetLayout });
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ revision, scope: 'winter control and static layout; source scripts disabled', report }));
} finally {
  socket?.close(); chrome.kill('SIGTERM');
  await new Promise(resolve => { if (chrome.exitCode !== null || chrome.signalCode !== null) resolve(); else chrome.once('exit', resolve); });
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  reference.closeAllConnections(); await new Promise(resolve => reference.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
