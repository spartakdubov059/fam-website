import {accountRecoveryTicket,confirmTargetByEmail,finishLegacyAccountLink} from './legacy-account-link.js';

const pendingKey='volna-account-link-pending';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function validLinkPending(value,now=Date.now()){
  return value&&Object.keys(value).length===2&&/^[a-f0-9]{64}$/.test(value.challengeId||'')
    &&Number.isSafeInteger(value.expires)&&value.expires>now&&value.expires<=now+300000;
}

// Passwords go directly to the configured source identity provider. No source
// session or password is stored by this application. The server verifies the
// returned signed proof independently before linking.
export async function signInLegacy(config,email,password,fetchImpl=globalThis.fetch){
  const response=await fetchImpl(config.issuer+'/token?grant_type=password',{
    method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(15000),
    headers:{apikey:config.publicKey,'content-type':'application/json'},body:JSON.stringify({email,password})});
  const data=await response.json();
  if(!response.ok||!uuid.test(data?.user?.id||'')||typeof data.access_token!=='string'
    ||data.access_token.length<20||data.access_token.length>8192||data.token_type?.toLowerCase()!=='bearer')
    throw Error('source_login_unavailable');
  return {userId:data.user.id,token:data.access_token};
}
export async function signOutLegacy(config,token,fetchImpl=globalThis.fetch){
  // Never use the default global logout, which would end other sessions.
  try { await fetchImpl(config.issuer+'/logout?scope=local',{method:'POST',credentials:'omit',cache:'no-store',
    redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000),
    headers:{apikey:config.publicKey,authorization:'Bearer '+token}}); } catch {}
}
async function post(path,body,fetchImpl){
  const response=await fetchImpl(path,{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();if(!response.ok||!result?.ok)throw Error('link_unavailable');return result;
}

export async function initializeLegacyLinkUi({document=globalThis.document,fetchImpl=globalThis.fetch,
  storage=globalThis.sessionStorage,location=globalThis.location,promptImpl=globalThis.prompt}={}){
  if(!document||!storage||!location)return;
  let config;
  try{const response=await fetchImpl('/api/v1/account-link/config',{cache:'no-store',credentials:'same-origin'});
    if(!response.ok)return;config=await response.json();
    const url=new URL(config.issuer);
    if(!config.ok||url.protocol!=='https:'||!/^[a-z0-9-]+\.supabase\.co$/.test(url.hostname)
      ||url.pathname!=='/auth/v1'||url.href!==config.issuer||typeof config.publicKey!=='string')return;
  }catch{return;}
  const main=document.getElementById('mainContent');if(!main||document.getElementById('ruLegacyLink'))return;
  const element=(tag,text='')=>{const el=document.createElement(tag);el.textContent=text;return el;};
  const section=element('section');section.id='ruLegacyLink';section.className='ru-account-workflow';
  section.append(element('h2','Перенос старого аккаунта'));
  const note=element('p','Войдите через Яндекс ID. Для подтверждения старого аккаунта потребуется повторный вход у прежнего провайдера. Пароль отправляется напрямую ему.');
  section.append(note);
  const login=element('a','Войти через Яндекс ID');login.href='/auth/yandex/start';section.append(login);
  const form=element('form');form.className='ru-listing-form';
  const email=element('input');email.type='email';email.required=true;email.autocomplete='username';
  const password=element('input');password.type='password';password.required=true;password.autocomplete='current-password';
  for(const [input,title] of [[email,'Почта старого аккаунта'],[password,'Пароль старого аккаунта']]){
    const label=element('label',title);label.append(input);form.append(label);
  }
  const consent=element('input');consent.type='checkbox';consent.required=true;
  const consentLabel=element('label','Согласен подтвердить вход у прежнего провайдера');consentLabel.append(consent);form.append(consentLabel);
  const submit=element('button','Начать связывание');submit.type='submit';submit.className='ru-button';form.append(submit);
  const status=element('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  section.append(form,status);main.prepend(section);
  if(config.recoveryAvailable===true){
    const recovery=element('button','Нет доступа к старому аккаунту');
    recovery.type='button';recovery.className='ru-button';section.append(recovery);
    const check=element('button','Проверить обращение');
    check.type='button';check.className='ru-button';section.append(check);
    const recoveryAction=async create=>{
      if(recovery.disabled||check.disabled)return;
      recovery.disabled=true;check.disabled=true;
      try{
        const result=await accountRecoveryTicket({create,fetchImpl,readCode:async()=>promptImpl('Введите код подтверждения Яндекс ID')});
        status.textContent=result.ticket
          ? 'Номер обращения: '+result.ticket+'. Передайте его уполномоченному сотруднику школы по согласованному каналу. Доступ к старому аккаунту пока не предоставлен.'
          : 'Действующего обращения нет. Его можно создать отдельно.';
      }catch{status.textContent='Не удалось подтвердить состояние обращения. Проверьте вход и повторите попытку.';}
      finally{recovery.disabled=false;check.disabled=false;}
    };
    recovery.addEventListener('click',()=>recoveryAction(true));
    check.addEventListener('click',()=>recoveryAction(false));
  }
  let pending=null;
  try{const raw=storage.getItem(pendingKey);if(raw){const parsed=JSON.parse(raw);if(validLinkPending(parsed))pending=parsed;else storage.removeItem(pendingKey);}}catch{}
  if(pending){
    submit.textContent='Подтвердить старый аккаунт';status.textContent='После входа через Яндекс ID подтвердите старый аккаунт ещё раз.';
    const cancel=element('button','Отменить попытку связывания');cancel.type='button';cancel.className='ru-button';
    form.append(cancel);
    cancel.addEventListener('click',()=>{
      if(submit.disabled)return;
      try{storage.removeItem(pendingKey);}catch{status.textContent='Не удалось отменить попытку. Закройте вкладку и начните заново.';return;}
      pending=null;password.value='';consent.checked=false;submit.textContent='Начать связывание';
      cancel.hidden=true;status.textContent='Попытка отменена. Аккаунты не изменены.';
    });
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(!consent.checked||submit.disabled)return;
    submit.disabled=true;const secret=password.value;password.value='';let session;
    try{
      if(pending&&!validLinkPending(pending)){storage.removeItem(pendingKey);pending=null;throw Error('expired');}
      // The OAuth redirect creates a new session. Its confirmation must be
      // issued for that session before the final link can be accepted.
      if(pending){
        await confirmTargetByEmail({fetchImpl,readCode:async()=>promptImpl('Введите новый код подтверждения Яндекс ID'),
          onWait:seconds=>{status.textContent=`Повторная отправка кода через ${seconds + 1} сек.`;}});
        if(!validLinkPending(pending))throw Error('expired');
      }
      session=await signInLegacy(config,email.value,secret,fetchImpl);
      if(pending){
        await finishLegacyAccountLink({challengeId:pending.challengeId,obtainLegacyProof:async()=>session.token,fetchImpl});
        storage.removeItem(pendingKey);pending=null;status.textContent='Аккаунты связаны. Обновите страницу.';form.hidden=true;
      }else{
        const sessionUserId=session.userId;
        await signOutLegacy(config,session.token,fetchImpl);session=null;
        await confirmTargetByEmail({fetchImpl,readCode:async()=>promptImpl('Введите код из письма Яндекс ID')});
        const result=await post('/api/v1/account-link/challenge',{legacyUserId:sessionUserId},fetchImpl);
        if(!/^[a-f0-9]{64}$/.test(result.challengeId||''))throw Error('invalid_challenge');
        storage.setItem(pendingKey,JSON.stringify({challengeId:result.challengeId,expires:Date.now()+300000}));
        location.assign('/auth/yandex/start?link_challenge='+result.challengeId);
      }
    }catch{status.textContent='Связывание не завершено. Проверьте вход и попробуйте снова. Данные не удалены.';}
    finally{if(session)await signOutLegacy(config,session.token,fetchImpl);submit.disabled=false;}
  });
}

if(globalThis.document)void initializeLegacyLinkUi();
