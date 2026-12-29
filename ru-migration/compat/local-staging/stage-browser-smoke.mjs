// Browser acceptance of the staging gate, real runtime, disposable YDB and private S3.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {createServer as httpsServer} from 'node:https';
import {request} from 'node:http';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createRuntime} from '../../app/backend/runtime.mjs';
import {createStageSyntheticAuth} from '../../app/backend/auth/stage-synthetic-auth.mjs';
import {createStagingServer,createStageLoginHandler} from '../../app/backend/staging-server.mjs';
import {createRequestHandler} from '../../app/backend/server.mjs';

export async function exerciseStageBrowser({runtimeEnv,marker}) {
  const executable=process.env.FAM_RU_CHROMIUM;
  if(!executable) throw Error('Chromium required');
  const dir=await mkdtemp(path.join(tmpdir(),'volna-stage-browser-'));
  let proxy,stage,runtime,chrome,socket,backendPort;
  const listen=server=>new Promise((resolve,reject)=>{
    server.once('error',reject);server.listen(0,'127.0.0.1',resolve);
  });
  const close=async server=>{
    if(!server?.listening)return;
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  };
  try{
    const key=path.join(dir,'key.pem'),cert=path.join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,
      '-days','1','-subj','/CN=localhost'],{stdio:'ignore'});
    proxy=httpsServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{
      const upstream=request({hostname:'127.0.0.1',port:backendPort,path:req.url,method:req.method,
        headers:req.headers},response=>{res.writeHead(response.statusCode,response.headers);response.pipe(res);});
      upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(upstream);
    });
    await listen(proxy);
    const origin='https://localhost:'+proxy.address().port, token=randomBytes(32).toString('base64url');
    const syntheticAuth=createStageSyntheticAuth({marker,secret:randomBytes(32).toString('base64url')});
    const env={...runtimeEnv,FAM_RU_STAGE_ONLY:'1',FAM_RU_STAGE_SYNTHETIC_LOGIN:'1',
      FAM_RU_YANDEX_CLIENT_ID:'a'.repeat(32),FAM_RU_YANDEX_REDIRECT_URI:origin+'/auth/yandex/callback',
      FAM_RU_SESSION_SECRET:randomBytes(32).toString('base64url'),FAM_RU_POSTBOX_FROM_EMAIL:'test@example.invalid'};
    delete env.FAM_RU_AUTH_ISSUER;delete env.FAM_RU_AUTH_AUDIENCE;delete env.FAM_RU_AUTH_JWKS_URL;
    runtime=await createRuntime(env,{stageAuthenticate:syntheticAuth.authenticate});
    const application=createRequestHandler(runtime);
    stage=createStagingServer({origin,accessToken:token,handler:createStageLoginHandler({
      syntheticAuth,authApi:runtime.authApi,application})});
    await listen(stage);backendPort=stage.address().port;
    const profile=path.join(dir,'profile'),args=['--headless','--disable-gpu','--disable-background-networking',
      '--ignore-certificate-errors','--remote-debugging-port=0','--user-data-dir='+profile];
    if(process.env.FAM_RU_CHROMIUM_NO_SANDBOX==='1')args.push('--no-sandbox');
    chrome=spawn(executable,[...args,'about:blank'],{stdio:'ignore'});
    let page;
    for(let i=0;i<200&&chrome.exitCode===null;i++){
      try{
        const port=Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);
        const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        page=pages.find(p=>p.type==='page'&&p.webSocketDebuggerUrl);if(page)break;
      }catch{}
      await delay(100);
    }
    assert.ok(page,'Chromium debugging endpoint unavailable');
    socket=new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
    let id=0;const pending=new Map(),errors=[];
    const send=(method,params={})=>new Promise((resolve,reject)=>{
      const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error(method+' timeout'));},15000);
      pending.set(key,{resolve,reject,timer});socket.send(JSON.stringify({id:key,method,params}));
    });
    const handle=(method,params)=>void send(method,params).catch(e=>{
      if(!e.message.includes('Invalid InterceptionId'))errors.push(e.message);
    });
    socket.onmessage=event=>{
      const msg=JSON.parse(event.data),task=pending.get(msg.id);
      if(task){pending.delete(msg.id);clearTimeout(task.timer);msg.error?task.reject(Error(msg.error.message)):task.resolve(msg.result);}
      if(msg.method==='Fetch.requestPaused'){
        const requestId=msg.params.requestId,url=new URL(msg.params.request.url);
        handle(url.origin===origin?'Fetch.continueRequest':'Fetch.failRequest',
          url.origin===origin?{requestId}:{requestId,errorReason:'BlockedByClient'});
      }
      if(msg.method==='Fetch.authRequired'){
        const allowed=msg.params.authChallenge.origin===origin;
        handle('Fetch.continueWithAuth',{requestId:msg.params.requestId,authChallengeResponse:allowed
          ?{response:'ProvideCredentials',username:'demo',password:token}:{response:'CancelAuth'}});
      }
    };
    const evaluate=async expression=>{
      const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(r.exceptionDetails)throw Error(r.exceptionDetails.text);
      return r.result.value;
    };
    const until=async expression=>{
      for(let i=0;i<250;i++){try{if(await evaluate(expression))return;}catch{}await delay(100);}
      throw Error('Browser condition timed out: '+expression);
    };
    const openMessages=async()=>{
      await until("(() => {const button=document.querySelector('#ruOpenMessages'); if(!button)return false; if(button.getAttribute('aria-expanded')!=='true')button.click(); return button.getAttribute('aria-expanded')==='true';})()");
      await until("!!document.querySelector('#ruMessageList .ru-message-dialog')");
    };
    await send('Page.enable');await send('Runtime.enable');await send('Fetch.enable',{handleAuthRequests:true});
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await send('Page.navigate',{url:origin+'/staging'});
    await until("!!document.querySelector('button[value=student]')");
    await evaluate("document.querySelector('button[value=student]').click()");
    await until("location.pathname==='/' && document.readyState==='complete' && !!document.querySelector('#ruListingForm')");
    await until("fetch('/api/v1/me').then(r=>r.json()).then(x=>x.profile?.role==='student')");
    const evidence=await evaluate(`(async()=>{
      const listings=await (await fetch('/api/v1/listings')).json();
      const listing=listings.listings.find(x=>x.title==='Сборник задач');
      if(!listing)return {listing:false};
      const response=await fetch('/api/v1/listings/'+listing.id+'/photo');
      return {listing:true,photo:response.status,bytes:(await response.arrayBuffer()).byteLength,
        width:document.documentElement.clientWidth,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth};
    })()`);
    assert.equal(evidence.listing,true);assert.equal(evidence.photo,200);assert.ok(evidence.bytes>0);
    assert.equal(evidence.width,390);assert.equal(evidence.overflow,false);
    await until("document.querySelector('#ruListingForm')?.getAttribute('data-ru-listing-ready')==='true'");
    await evaluate(`(async()=>{
      document.querySelector('#ruCreateListing').click();
      const form=document.querySelector('#ruListingForm');
      form.elements.title.value='Стендовая проверка фото';
      form.elements.description.value='Вымышленное объявление для проверки';
      form.elements.category.value='Учёба';
      const canvas=document.createElement('canvas');canvas.width=canvas.height=32;
      canvas.getContext('2d').fillRect(0,0,32,32);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const transfer=new DataTransfer();transfer.items.add(new File([blob],'synthetic.png',{type:'image/png'}));
      form.elements.photo.files=transfer.files;form.requestSubmit();
    })()`);
    await until("document.querySelector('#ruSubmitStatus')?.textContent.includes('отправлено')");
    const created=await evaluate("fetch('/api/v1/me/listings').then(r=>r.json()).then(x=>x.listings.find(l=>l.title==='Стендовая проверка фото'))");
    assert.ok(created?.id);assert.equal(created.photo_status,'pending');
    await evaluate("document.querySelector('#ruTabbar [data-ru-view=messages]').click()");
    await until("location.hash==='#messages' && document.querySelector('#mainContent')?.dataset.ruActiveView==='messages'");
    await send('Page.navigate',{url:origin+'/staging'});
    await until("!!document.querySelector('button[value=admin]')");
    await evaluate("document.querySelector('button[value=admin]').click()");
    await until("location.pathname==='/' && fetch('/api/v1/me').then(r=>r.json()).then(x=>x.profile?.role==='school_admin')");
    const card=" [...document.querySelectorAll('#ruModerationQueue .ru-moderation-card')].find(c=>c.querySelector('h3')?.textContent==='Стендовая проверка фото')";
    await until(`!!(${card})?.querySelector('button')`);
    await evaluate(`(${card})?.scrollIntoView(); if ((${card})?.querySelector('img')) (${card}).querySelector('img').loading='eager'`);
    await until(`(${card})?.querySelector('img')?.naturalWidth > 0`);
    await evaluate(`[...(${card}).querySelectorAll('button')].find(b=>b.textContent==='Одобрить фото').click()`);
    await until(`[...(${card})?.querySelectorAll('button') || []].some(b=>b.textContent==='Опубликовать')`);
    await evaluate(`[...(${card}).querySelectorAll('button')].find(b=>b.textContent==='Опубликовать').click()`);
    await until(`!(${card})`);
    await send('Page.navigate',{url:origin+'/staging'});
    await until("!!document.querySelector('button[value=second]')");
    await evaluate("document.querySelector('button[value=second]').click()");
    await until("location.pathname==='/' && fetch('/api/v1/me').then(r=>r.json()).then(x=>x.profile?.role==='student')");
    assert.equal(await evaluate(`fetch('/api/v1/listings/${created.id}/photo').then(r=>r.status)`),200);
    // Exercise the real messaging form and manual review under separate roles.
    await openMessages();
    await evaluate("document.querySelector('#ruMessageList .ru-message-dialog').click()");
    await until("!!document.querySelector('#ruMessageForm') && !document.querySelector('#ruMessageForm').hidden");
    await evaluate(`(() => {
      const form=document.querySelector('#ruMessageForm');
      form.elements.body.value='Стендовый ответ для проверки';
      form.requestSubmit();
    })()`);
    await until("document.querySelector('#ruMessagesStatus')?.textContent.includes('на проверку')");
    await send('Page.navigate',{url:origin+'/staging'});
    await until("!!document.querySelector('button[value=admin]')");
    await evaluate("document.querySelector('button[value=admin]').click()");
    await until("location.pathname==='/' && fetch('/api/v1/me').then(r=>r.json()).then(x=>x.profile?.role==='school_admin')");
    const messageCard="[...document.querySelectorAll('#ruModerationQueue article')].find(c=>c.textContent.includes('Стендовый ответ для проверки'))";
    await until(`!!(${messageCard})?.querySelector('button')`);
    await evaluate(`[...(${messageCard}).querySelectorAll('button')].find(b=>b.textContent==='Одобрить и доставить').click()`);
    await until(`!(${messageCard})`);
    await send('Page.navigate',{url:origin+'/staging'});
    await until("!!document.querySelector('button[value=student]')");
    await evaluate("document.querySelector('button[value=student]').click()");
    await until("location.pathname==='/' && fetch('/api/v1/me').then(r=>r.json()).then(x=>x.profile?.role==='student')");
    await openMessages();
    const deliveredDialog = "[...document.querySelectorAll('#ruMessageList button.ru-message-dialog')].find(b=>b.textContent.includes('Стендовый ответ для проверки'))";
    await until(`!!(${deliveredDialog})`);
    await evaluate(`(${deliveredDialog}).click()`);
    await until("[...document.querySelectorAll('.ru-message-bubble')].some(b=>b.textContent==='Стендовый ответ для проверки')");
    const selectRole=async (label,role)=>{
      await send('Page.navigate',{url:origin+'/staging'});
      await until("!!document.querySelector('button[value="+label+"]')");
      await evaluate("document.querySelector('button[value="+label+"]').click()");
      await until("location.pathname==='/' && fetch('/api/v1/me').then(r=>r.json()).then(x=>x.profile?.role==='"+role+"')");
    };
    await until("!!document.querySelector('#ruBoardCategoryAfisha')");
    await evaluate("document.querySelector('#ruBoardCategoryAfisha').click()");
    const eventCard="[...document.querySelectorAll('#ruPulse [data-ru-board-event]')].find(c=>c.textContent.includes('Книжный клуб'))";
    await until(`!!(${eventCard})?.querySelector('.ru-event-register')`);
    await evaluate(`(${eventCard}).querySelector('.ru-event-register').click()`);
    await until(`(${eventCard})?.querySelector('.ru-event-register')?.textContent==='Вы записаны'`);
    await evaluate(`(${eventCard}).querySelector('.ru-event-cancel').click()`);
    await until(`(${eventCard})?.querySelector('.ru-event-action-status')?.textContent==='Запись отменена.'`);
    // The board tab can retain the Afisha category. Start a fresh board view
    // before looking for a non-event listing.
    await send('Page.navigate',{url:origin+'/'});
    await until("location.pathname==='/' && document.readyState==='complete' && !!document.querySelector('#publicListings')");
    const listingCard="[...document.querySelectorAll('#publicListings .ru-listing-card:not([hidden])')].find(c=>c.textContent.includes('Сборник задач'))";
    await until(`!!(${listingCard})?.querySelector('.ru-favorite-toggle')`);
    await evaluate(`(${listingCard}).querySelector('.ru-favorite-toggle').click()`);
    await until(`(${listingCard})?.querySelector('.ru-favorite-toggle')?.getAttribute('aria-pressed')==='true'`);
    await evaluate("document.querySelector('#ruTabbar [data-ru-view=favorites]').click()");
    await until(`!!(${listingCard})?.querySelector('.ru-favorite-toggle[aria-pressed=true]')`);
    await evaluate("document.querySelector('#ruOpenNotifications').click()");
    await until("!document.querySelector('#ruNotifications').hidden && !!document.querySelector('#ruNotificationStatus')?.textContent");
    await evaluate("document.querySelector('#ruTabbar [data-ru-view=board]').click()");
    const poll="[...document.querySelectorAll('#ruPulse .ru-pulse-poll')].find(c=>c.textContent.includes('Какую выставку устроим?'))";
    await until(`!!(${poll})?.querySelector('.ru-pulse-vote')`);
    await evaluate(`[...(${poll}).querySelectorAll('.ru-pulse-vote')].find(b=>b.textContent==='Книги').click()`);
    await until(`(${poll})?.textContent.includes('Спасибо')`);
    await until("!!document.querySelector('#ruIdeaForm') && !document.querySelector('#ruIdeaHistory').hidden");
    await evaluate(`(async()=>{
      const form=document.querySelector('#ruIdeaForm');form.elements.idea.value='Стендовая полка для книг';
      const canvas=document.createElement('canvas');canvas.width=canvas.height=32;
      canvas.getContext('2d').fillRect(0,0,32,32);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const transfer=new DataTransfer();transfer.items.add(new File([blob],'idea.png',{type:'image/png'}));
      form.elements.idea_images.files=transfer.files;form.requestSubmit();
    })()`);
    await until("document.querySelector('#ruIdeaHistory .ru-idea-history-text')?.textContent==='Стендовая полка для книг'");
    const idea=await evaluate("fetch('/api/v1/me/ideas').then(r=>r.json()).then(x=>x.ideas.find(i=>i.text==='Стендовая полка для книг'))");
    assert.ok(idea?.id);assert.equal(idea.image_status,'pending');
    await selectRole('second','student');
    assert.equal(await evaluate(`fetch('/api/v1/ideas/${idea.id}/images/0').then(r=>r.status)`),404);
    await selectRole('admin','school_admin');
    const ideaCard="[...document.querySelectorAll('#ruModerationQueue article')].find(c=>c.textContent.includes('Стендовая полка для книг'))";
    await until(`!!(${ideaCard})?.querySelector('img')`);
    await evaluate(`(${ideaCard}).scrollIntoView(); (${ideaCard}).querySelector('img').loading='eager'`);
    await until(`(${ideaCard})?.querySelector('img')?.naturalWidth > 0`);
    await evaluate(`[...(${ideaCard}).querySelectorAll('button')].find(b=>b.textContent==='Одобрить текст').click()`);
    await until(`(${ideaCard})?.textContent.includes('Текст одобрен школой.')`);
    await evaluate(`[...(${ideaCard}).querySelectorAll('button')].find(b=>b.textContent==='Одобрить фото').click()`);
    await until(`(${ideaCard})?.textContent.includes('Фото одобрены')`);
    await selectRole('council','council_member');
    const workflow="[...document.querySelectorAll('#ruModerationQueue article')].find(c=>c.textContent.includes('Стендовая полка для книг') && c.textContent.includes('Статус:'))";
    await until(`!!(${workflow})?.querySelector('button')`);
    await evaluate(`[...(${workflow}).querySelectorAll('button')].find(b=>b.textContent==='Взять в работу').click()`);
    await until(`(${workflow})?.textContent.includes('Статус: В работе')`);
    await evaluate(`[...(${workflow}).querySelectorAll('button')].find(b=>b.textContent==='Отметить выполненной').click()`);
    await until(`(${workflow})?.textContent.includes('Статус: Выполнена')`);
    await selectRole('student','student');
    await until("document.querySelector('#ruIdeaHistory .ru-idea-history-status')?.textContent==='Выполнено'");
    assert.deepEqual(errors,[]);
    console.log('STAGING_BROWSER_PASS: gated roles, actual YDB, private S3 photo, mobile submission, messaging, events, favorites, notifications, ideas, polls and moderation');
  }finally{
    socket?.close();chrome?.kill('SIGTERM');
    if(chrome)await new Promise(resolve=>{if(chrome.exitCode!==null||chrome.signalCode!==null)resolve();else chrome.once('exit',resolve);});
    await close(stage);await close(proxy);await runtime?.close();
    await rm(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100});
  }
}
