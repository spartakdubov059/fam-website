import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Read-only Chromium emulation against the loopback synthetic preview.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (!process.env.FAM_RU_CHROMIUM) throw new Error('Set FAM_RU_CHROMIUM');
const profile = await mkdtemp(join(tmpdir(), 'volna-mobile-audit-'));
const browser = spawn(process.env.FAM_RU_CHROMIUM, ['--headless', '--disable-gpu',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let socket;
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; }
    catch { await delay(100); }
  }
  if (!port) throw new Error('Chromium did not start');
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map(), errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    message.error ? item.reject(new Error(message.error.message)) : item.resolve(message.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 150; i++) {
      try { if (await evaluate(expression)) return; } catch { /* navigation */ }
      await delay(100);
    }
    throw new Error('Page did not become ready');
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Performance.enable');
  const results = [];
  for (const width of [320, 390, 768]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Page.navigate', { url: origin + '/' });
    await until(`document.readyState === 'complete' && document.documentElement.clientWidth === ${width}
      && !!document.querySelector('#ruHeroNext') && !!document.querySelector('#ruTabbar')`);
    const result = await evaluate(`(async () => {
      const tab = document.querySelector('#ruTabbar');
      const frames = []; let previous;
      const start = performance.now();
      await new Promise(resolve => {
        function frame(now) {
          if (previous !== undefined) frames.push(now - previous);
          previous = now;
          if (now - start < 1500) requestAnimationFrame(frame); else resolve();
        }
        requestAnimationFrame(frame);
      });
      frames.sort((a,b) => a-b);
      const style = getComputedStyle(tab);
      return { width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        tabVisible: tab.getBoundingClientRect().width > 0, glass: style.backdropFilter || style.webkitBackdropFilter,
        frameCount: frames.length, p95FrameMs: Math.round(frames[Math.floor(frames.length * .95)] || 0) };
    })()`);
    assert.equal(result.scrollWidth, width, 'horizontal overflow');
    assert.equal(result.tabVisible, true);
    assert.match(result.glass, /blur/);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await until("document.querySelector('#ruHeroRotation')?.getAttribute('aria-pressed') === 'false'");
    await evaluate("document.querySelector('#ruHeroNext').click()");
    await send('Emulation.setEmulatedMedia', { features: [] });
    results.push(result);
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ mode: 'chromium-emulation', results,
    energy: 'Physical iPhone energy consumption was not measured.' }, null, 2));
} finally {
  socket?.close();
  if (browser.exitCode === null) { browser.kill(); await new Promise(resolve => browser.once('exit', resolve)); }
  await rm(profile, { recursive: true, force: true });
}
