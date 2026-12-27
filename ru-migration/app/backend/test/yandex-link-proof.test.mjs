import test from 'node:test';
import assert from 'node:assert/strict';
import { createYandexLinkProofVerifier } from '../auth/yandex-link-proof.mjs';
import { createTestYandexAuth as createYandexIdAuth } from './helpers/yandex-test-auth.mjs';
import { createLegacyAccountLinkService } from '../services/legacy-account-link.mjs';
import { createStepUpCookie } from '../auth/step-up-cookie.mjs';

const challenge='a'.repeat(64),now=1_800_000_000_000;
const identity=overrides=>({issuer:'https://login.yandex.ru',subject:'123456789',link_challenge:challenge,
  authenticated_at:null,session_issued_at:1_800_000_000,step_up_confirmed_at:1_800_000_000,email:'student@example.test',...overrides});

test('Yandex link proof binds the verified session subject, challenge and five-minute freshness',async()=>{
  const verifier=createYandexLinkProofVerifier({authenticate:async request=>request.identity,now:()=>now});
  assert.deepEqual(await verifier({identity:identity()},challenge),{
    challengeId:challenge,issuer:'https://login.yandex.ru',subject:'123456789',verifiedAt:1_800_000_000,
  });
  assert.equal(await verifier({identity:identity({link_challenge:'b'.repeat(64)})},challenge),null);
  assert.equal(await verifier({identity:identity({step_up_confirmed_at:null})},challenge),null);
  assert.equal(await verifier({identity:identity({step_up_confirmed_at:null,authenticated_at:1_800_000_000})},challenge),null,
    'provider authentication time cannot replace the signed step-up');
  assert.equal(await verifier({identity:identity({step_up_confirmed_at:1_800_000_000-301})},challenge),null);
  assert.equal(await verifier({identity:identity({step_up_confirmed_at:1_800_000_001})},challenge),null);
});

test('Yandex link proof rejects invalid provider identity, extra claims, bad challenge, and adapter errors',async()=>{
  const verifier=createYandexLinkProofVerifier({authenticate:async request=>request.identity,now:()=>now});
  assert.equal(await verifier({identity:identity({issuer:'https://attacker.example'})},challenge),null);
  assert.equal(await verifier({identity:identity({subject:'not-numeric'})},challenge),null);
  assert.equal(await verifier({identity:identity({unexpected:true})},challenge),null);
  assert.equal(await verifier({identity:identity()},'invalid'),null);
  const broken=createYandexLinkProofVerifier({authenticate:async()=>{throw Error('private');},now:()=>now});
  assert.equal(await broken({},challenge),null);
});

test('OAuth callback produces only a challenge-matched short-lived Yandex link receipt',async()=>{
  let currentTime=now;
  const auth=createYandexIdAuth({clientId:'synthetic-client',redirectUri:'https://fam.example/auth/yandex/callback',
    sessionSecret:'test-session-secret-with-32-bytes-minimum',now:()=>currentTime,
    fetchImpl:async url=>String(url)==='https://oauth.yandex.ru/token'
      ?{ok:true,json:async()=>({token_type:'bearer',access_token:'synthetic-access-token'})}
      :{ok:true,json:async()=>({id:'123456789',client_id:'synthetic-client'})}});
  const start=await auth.handle({method:'GET',url:`/auth/yandex/start?link_challenge=${challenge}`,headers:{}});
  const stateCookie=start.headers['set-cookie'].split(';',1)[0];
  const state=new URL(start.headers.location).searchParams.get('state');
  const callback=await auth.handle({method:'GET',url:`/auth/yandex/callback?${new URLSearchParams({state,code:'synthetic-code'})}`,
    headers:{cookie:stateCookie}});
  const sessionCookie=callback.headers['set-cookie'].find(value=>value.startsWith('__Host-fam_ru_session=')).split(';',1)[0];
  const request={method:'GET',headers:{cookie:sessionCookie}};
  const plainVerifier=createYandexLinkProofVerifier({authenticate:auth.authenticate,now:()=>currentTime});
  assert.equal(await plainVerifier(request,challenge),null,'OAuth consent alone is insufficient');
  const stepUp=createStepUpCookie({secret:'synthetic-step-up-secret-with-32-bytes',now:()=>currentTime});
  const issued=stepUp.issue(await auth.authenticate(request)); // trusted successful step-up fixture
  request.headers.cookie+=`; ${issued.setCookie.split(';',1)[0]}`;
  const verifier=createYandexLinkProofVerifier({authenticate:async req=>{
    const identity=await auth.authenticate(req); const confirmed=stepUp.read(req,identity);
    return confirmed?{...identity,step_up_confirmed_at:confirmed}:identity;
  },now:()=>currentTime});
  assert.deepEqual(await verifier(request,challenge),{challengeId:challenge,issuer:'https://login.yandex.ru',
    subject:'123456789',verifiedAt:Math.floor(currentTime/1000)});
  const sourceProof={challengeId:challenge,userId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',profileVersion:'b'.repeat(64),
    verifiedAt:Math.floor(currentTime/1000),authUser:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:Math.floor(currentTime/1000)}};
  const writes=[];
  const linking=createLegacyAccountLinkService({now:()=>currentTime,
    verifyLegacyProof:async token=>token==='synthetic-source-proof'?sourceProof:null,
    verifyYandexProof:verifier,
    repository:{async linkVerifiedAccount(value){writes.push(value);return{ok:true,code:'LINKED'};}}});
  assert.deepEqual(await linking.link({challengeId:challenge,legacyProof:'synthetic-source-proof'},request),{ok:true,code:'LINKED'});
  assert.deepEqual(writes,[{challengeId:challenge,legacyUserId:sourceProof.userId,profileVersion:sourceProof.profileVersion,
    issuer:'https://login.yandex.ru',subject:'123456789'}]);
  assert.equal(await verifier(request,'b'.repeat(64)),null);
  assert.deepEqual(await linking.link({challengeId:'b'.repeat(64),legacyProof:'synthetic-source-proof'},request),
    {ok:false,code:'LINK_UNAVAILABLE'});
  assert.equal(writes.length,1);
  currentTime+=301_000;
  assert.equal(await verifier(request,challenge),null);
});
