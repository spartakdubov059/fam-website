// Browser-only staging OAuth rehearsal. The provider and TLS are local fixtures.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer as httpsServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createStageLoginHandler, createStagingServer } from '../../app/backend/staging-server.mjs';
import { createStageSyntheticAuth } from '../../app/backend/auth/stage-synthetic-auth.mjs';
import { createYandexIdAuth } from '../../app/backend/auth/yandex-id.mjs';
import { createRequestHandler } from '../../app/backend/server.mjs';

const executable = process.env.FAM_RU_CHROMIUM;
if (!executable) throw Error('Set FAM_RU_CHROMIUM');
const dir = await mkdtemp(join(tmpdir(), 'volna-oauth-browser-'));
let chrome, socket, stage, proxy;
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
});
const close = async server => {
  if (!server?.listening) return;
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
};
try {
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,
    '-days','1','-subj','/CN=localhost'], { stdio: 'ignore' });
  let backendPort;
  proxy = httpsServer({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => {
    const upstream = httpRequest({ hostname: '127.0.0.1', port: backendPort, path: req.url,
      method: req.method, headers: req.headers }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  await listen(proxy);
  const origin = 'https://localhost:' + proxy.address().port;
  const token = randomBytes(32).toString('base64url'), sessions = new Map(), providerCalls = [], navigations = [];
  const auth = createYandexIdAuth({
    clientId: 'synthetic-client', redirectUri: origin + '/auth/yandex/callback',
    sessionSecret: randomBytes(32).toString('base64url'),
    sessionStore: {
      async register(session) { sessions.set(session.sid, session); return true; },
      async isActive({ sid, issuer, subject }) {
        const s = sessions.get(sid); return Boolean(s && s.issuer === issuer && s.subject === subject);
      },
      async revoke(sid) { sessions.delete(sid); return true; },
    },
    fetchImpl: async (url, options) => {
      providerCalls.push(String(url));
      if (String(url) === 'https://oauth.yandex.ru/token') {
        assert.ok(options.body.get('code_verifier'));
        assert.equal(options.body.get('redirect_uri'), origin + '/auth/yandex/callback');
        return { ok: true, json: async () => ({ token_type: 'bearer', access_token: 'synthetic-token' }) };
      }
      assert.equal(String(url), 'https://login.yandex.ru/info?format=json');
      return { ok: true, json: async () => ({ id: '123456789', client_id: 'synthetic-client' }) };
    },
  });
  const marker = 'a'.repeat(32);
  const syntheticAuth = createStageSyntheticAuth({ marker, secret: randomBytes(32).toString('base64url') });
  const app = createRequestHandler({ authApi: auth.handle });
  stage = createStagingServer({ origin, accessToken: token, handler: createStageLoginHandler({ syntheticAuth, authApi: auth.handle, application: async (req, res) => {
    if (req.headers['sec-fetch-mode'] === 'navigate') navigations.push([req.url.split('?')[0], req.headers['sec-fetch-site']]);
    if (req.url === '/test-session') {
      const identity = syntheticAuth.authenticate(req) || await auth.authenticate(req);
      res.writeHead(identity ? 200 : 401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ subject: identity?.subject }));
    }
    return app(req, res);
  } }) });
  await listen(stage); backendPort = stage.address().port;
  const profile = join(dir, 'profile');
  const args = ['--headless','--disable-gpu','--disable-background-networking','--ignore-certificate-errors',
    '--remote-debugging-port=0','--user-data-dir=' + profile];
  if (process.env.FAM_RU_CHROMIUM_NO_SANDBOX === '1') args.push('--no-sandbox');
  chrome = spawn(executable, [...args, 'about:blank'], { stdio: 'ignore' });
  let page;
  for (let i=0; i<200 && chrome.exitCode===null; i++) {
    try {
      const port = Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      page = pages.find(p => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) break;
    } catch {}
    await delay(100);
  }
  assert.ok(page, 'Chromium debugging endpoint unavailable');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { socket.onopen=resolve; socket.onerror=reject; });
  let id=0, redirects=0; const pending=new Map(), errors=[];
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const key=++id, timer=setTimeout(()=>{pending.delete(key);reject(Error(method+' timeout'));},15000);
    pending.set(key,{resolve,reject,timer}); socket.send(JSON.stringify({id:key,method,params}));
  });
  const handle = (method,params) => void send(method,params).catch(error => {
    if (error.message !== 'Invalid InterceptionId.') errors.push(error.message);
  });
  socket.onmessage=event=>{
    const msg=JSON.parse(event.data), task=pending.get(msg.id);
    if(task){pending.delete(msg.id);clearTimeout(task.timer);msg.error?task.reject(Error(msg.error.message)):task.resolve(msg.result);}
    if(msg.method==='Fetch.requestPaused'){
      const url=new URL(msg.params.request.url), requestId=msg.params.requestId;
      if(url.origin===origin) handle('Fetch.continueRequest',{requestId});
      else if(url.origin==='https://oauth.yandex.ru' && url.pathname==='/authorize'){
        redirects++;
        const callback=new URL(origin+'/auth/yandex/callback');
        callback.search=new URLSearchParams({state:url.searchParams.get('state'),code:'synthetic-code'}).toString();
        // Load a provider document first so the browser assigns the real
        // cross-site initiator to its callback navigation.
        const html = '<!doctype html><script>location.replace(' + JSON.stringify(callback.href) + ')</script>';
        handle('Fetch.fulfillRequest',{requestId,responseCode:200,
          responseHeaders:[{name:'content-type',value:'text/html; charset=utf-8'}],body:Buffer.from(html).toString('base64')});
      } else handle('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    }
    if(msg.method==='Fetch.authRequired'){
      const allowed=msg.params.authChallenge.origin===origin;
      handle('Fetch.continueWithAuth',{requestId:msg.params.requestId,authChallengeResponse:allowed
        ?{response:'ProvideCredentials',username:'demo',password:token}:{response:'CancelAuth'}});
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable',{handleAuthRequests:true});
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await send('Page.navigate',{url:origin+'/auth/yandex/start'});
  let subject;
  for(let i=0;i<200;i++){
    try {
      const r=await send('Runtime.evaluate',{expression:`location.origin === ${JSON.stringify(origin)} && location.pathname === '/' && document.readyState === 'complete' ? fetch('/test-session').then(r=>r.json()).then(x=>x.subject) : null`,returnByValue:true,awaitPromise:true});
      subject=r.result.value; if(subject) break;
    } catch {}
    await delay(100);
  }
  assert.equal(subject,'123456789','OAuth must return to the authenticated staging page');
  assert.equal(redirects,1); assert.equal(sessions.size,1);
  assert.ok(navigations.some(([path,site]) => path === '/auth/yandex/callback' && site === 'cross-site'),
    'The simulated provider must cause a cross-site callback navigation');
  assert.ok(navigations.some(([path,site]) => path === '/' && site === 'cross-site'),
    'The OAuth 303 must return to the home page with cross-site metadata');
  assert.deepEqual(providerCalls,['https://oauth.yandex.ru/token','https://login.yandex.ru/info?format=json']);
  async function waitFor(expression, expected) {
    for (let i=0; i<200; i++) {
      try {
        const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
        if (r.result.value === expected) return;
      } catch {}
      await delay(100);
    }
    assert.fail('Browser did not reach expected synthetic state');
  }
  await send('Page.navigate',{url:origin+'/staging'});
  await waitFor("document.readyState === 'complete' && !!document.querySelector('button[value=admin]')",true);
  await send('Runtime.evaluate',{expression:"document.querySelector('button[value=admin]').click()"});
  await waitFor("location.pathname === '/' && document.readyState === 'complete' ? fetch('/test-session').then(r=>r.json()).then(x=>x.subject) : null",marker+':admin');
  assert.equal(sessions.size,0,'Switching roles must revoke the real session');
  await send('Page.navigate',{url:origin+'/staging'});
  await waitFor("document.readyState === 'complete' && !!document.querySelector('button[value=second]')",true);
  await send('Runtime.evaluate',{expression:"document.querySelector('button[value=second]').click()"});
  await waitFor("location.pathname === '/' && document.readyState === 'complete' ? fetch('/test-session').then(r=>r.json()).then(x=>x.subject) : null",marker+':second');
  await waitFor("fetch('/auth/yandex/logout',{method:'POST'}).then(r=>r.status)",204);
  await waitFor("fetch('/test-session').then(r=>r.status)",401);
  assert.deepEqual(errors,[]);
  console.log('Mobile staging OAuth and synthetic role switching passed with local provider');
} finally {
  socket?.close(); chrome?.kill('SIGTERM');
  if(chrome) await new Promise(resolve=>{if(chrome.exitCode!==null||chrome.signalCode!==null)resolve();else chrome.once('exit',resolve);});
  await close(stage); await close(proxy);
  await rm(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100});
}
