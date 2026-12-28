import test from 'node:test';
import assert from 'node:assert/strict';
import {signInLegacy,signOutLegacy,validLinkPending,initializeLegacyLinkUi} from '../../web/legacy-link-ui.js';
import {accountRecoveryTicket,confirmTargetByEmail} from '../../web/legacy-account-link.js';

const config={issuer:'https://synthetic.supabase.co/auth/v1',publicKey:'sb_publishable_synthetic'};
test('checking a recovery ticket never creates one and requires fresh confirmation',async()=>{
  const calls=[],ticket='11111111-1111-4111-8111-111111111111';
  let result={ok:true,ticket:null,status:null};
  const fetchImpl=async(url,init)=>{
    calls.push({url,method:init.method,body:init.body});
    return Response.json(url.includes('/step-up/')?{ok:true}:result);
  };
  const options={fetchImpl,readCode:async()=> '123456'};
  assert.deepEqual(await accountRecoveryTicket(options),{ticket:null,status:null});
  assert.deepEqual(calls.map(c=>c.method),['POST','POST','GET']);
  result={ok:true,ticket,status:'pending'};
  assert.deepEqual(await accountRecoveryTicket({...options,create:true}),{ticket,status:'pending'});
  assert.equal(calls.at(-1).method,'POST');
  result={ok:true,ticket,status:'approved'};
  await assert.rejects(accountRecoveryTicket(options),/recovery_unavailable/);
  result={ok:true,ticket:null,status:null};
  await assert.rejects(accountRecoveryTicket({...options,create:true}),/recovery_unavailable/);
});
test('linking can verify an existing email code without sending another',async()=>{
  const actions=[];
  await confirmTargetByEmail({readCode:async()=> '123456',fetchImpl:async(_url,init)=>{
    const body=JSON.parse(init.body);actions.push(body);
    return body.action==='send' ? Response.json({error:'verification_code_already_sent'},{status:429}) : Response.json({ok:true});
  }});
  assert.deepEqual(actions,[{action:'send'},{action:'verify',code:'123456'}]);
  await assert.rejects(confirmTargetByEmail({readCode:async()=> '123456',
    fetchImpl:async()=>Response.json({error:'email_delivery_unavailable'},{status:503})}));
});
test('source login sends credentials only to the configured source without browser storage',async()=>{
  const calls=[];
  const session=await signInLegacy(config,'synthetic@example.test','synthetic-password',async(url,init)=>{
    calls.push({url,init});return Response.json({user:{id:'11111111-1111-4111-8111-111111111111'},
      access_token:'synthetic-token-long-enough',token_type:'bearer'});
  });
  assert.equal(session.userId,'11111111-1111-4111-8111-111111111111');
  assert.equal(calls[0].url,config.issuer+'/token?grant_type=password');
  assert.equal(calls[0].init.credentials,'omit');assert.equal(calls[0].init.redirect,'error');
  assert.equal(calls[0].init.referrerPolicy,'no-referrer');
  assert.deepEqual(JSON.parse(calls[0].init.body),{email:'synthetic@example.test',password:'synthetic-password'});
  await signOutLegacy(config,session.token,async(url,init)=>{calls.push({url,init});return new Response();});
  assert.equal(calls[1].url,config.issuer+'/logout?scope=local');
});
test('invalid source responses and expired challenges are rejected',async()=>{
  await assert.rejects(signInLegacy(config,'a','b',async()=>Response.json({error:'invalid'},{status:400})));
  const now=1000000,challengeId='a'.repeat(64);
  assert.equal(validLinkPending({challengeId,expires:now+1000},now),true);
  for(const value of [{challengeId,expires:now},{challengeId,expires:now+300001},{challengeId,expires:now+1000,token:'secret'}])
    assert.equal(validLinkPending(value,now),false);
});

test('consented flow binds the two sessions after redirect without storing credentials',async()=>{
  class Element {
    constructor(tag){this.tag=tag;this.children=[];this.value='';}
    append(...items){this.children.push(...items);}prepend(...items){this.children.unshift(...items);}
    setAttribute(){}addEventListener(type,fn){this[type]=fn;}
    find(predicate){return predicate(this)?this:this.children.map(x=>x.find(predicate)).find(Boolean);}
  }
  const storage=new Map(),sessionStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const calls=[],challengeId='a'.repeat(64);let redirect;
  const fetchImpl=async(url,init={})=>{
    calls.push({url,init});
    if(url==='/api/v1/account-link/config')return Response.json({ok:true,...config});
    if(url.includes('/token?'))return Response.json({user:{id:'11111111-1111-4111-8111-111111111111'},access_token:'synthetic-source-token-long',token_type:'bearer'});
    if(url.includes('/logout?'))return Response.json({});
    if(url.endsWith('/challenge'))return Response.json({ok:true,challengeId});
    return Response.json({ok:true});
  };
  function page(){const main=new Element('main');return {main,document:{createElement:t=>new Element(t),getElementById:id=>id==='mainContent'?main:null}};}
  async function submit(pageData){
    const form=pageData.main.find(x=>x.tag==='form');assert.ok(form);
    form.find(x=>x.type==='email').value='synthetic@example.test';
    form.find(x=>x.type==='password').value='synthetic-password';form.find(x=>x.type==='checkbox').checked=true;
    await form.submit({preventDefault(){}});
    assert.equal(form.find(x=>x.type==='password').value,'');
  }
  const options={fetchImpl,storage:sessionStorage,location:{assign:url=>{redirect=url;}},promptImpl:()=> '123456'};
  const first=page();await initializeLegacyLinkUi({...options,document:first.document});await submit(first);
  assert.equal(redirect,'/auth/yandex/start?link_challenge='+challengeId);
  assert.equal(storage.size,1);assert.deepEqual(Object.keys(JSON.parse([...storage.values()][0])).sort(),['challengeId','expires']);
  const cancelled=page();await initializeLegacyLinkUi({...options,document:cancelled.document});
  const cancel=cancelled.main.find(x=>x.textContent==='Отменить попытку связывания');
  assert.ok(cancel);cancel.click();
  assert.equal(storage.size,0);
  assert.equal(cancelled.main.find(x=>x.tag==='button'&&x.textContent==='Начать связывание').type,'submit');
  assert.ok(!calls.some(c=>c.url==='/api/v1/account-link/confirm'));
  await submit(first);
  const afterRedirect=calls.length;
  const second=page();await initializeLegacyLinkUi({...options,document:second.document});await submit(second);
  assert.equal(storage.size,0);
  const confirmIndex=calls.findIndex(c=>c.url==='/api/v1/account-link/confirm');
  const stepUps=calls.slice(afterRedirect).filter(c=>c.url==='/api/v1/me/step-up/email');
  assert.deepEqual(stepUps.map(c=>JSON.parse(c.init.body).action),['send','verify']);
  assert.ok(calls.slice(afterRedirect,confirmIndex).filter(c=>c.url==='/api/v1/me/step-up/email').length===2);
  const confirm=calls[confirmIndex];
  assert.deepEqual(JSON.parse(confirm.init.body),{challengeId,legacyProof:'synthetic-source-token-long'});
  assert.ok(calls.filter(c=>c.url.startsWith('/')).every(c=>!c.init.body?.includes('synthetic-password')));
});

test('fresh confirmation respects the email cooldown before retrying',async()=>{
  const actions=[];let waited=0,notice=0;
  await confirmTargetByEmail({readCode:async()=> '123456',wait:async ms=>{waited=ms;},onWait:seconds=>{notice=seconds;},
    fetchImpl:async(_url,init)=>{
      const action=JSON.parse(init.body).action;actions.push(action);
      if(actions.length===1)return Response.json({error:'email_send_cooldown',retry_after_seconds:42},{status:429});
      return Response.json({ok:true});
    }});
  assert.deepEqual(actions,['send','send','verify']);assert.equal(waited,43000);assert.equal(notice,42);
});
