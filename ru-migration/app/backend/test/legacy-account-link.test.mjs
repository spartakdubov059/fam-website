import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLegacyAccountLinkService } from '../services/legacy-account-link.mjs';
const fixture = ()=>{
 const challengeId='a'.repeat(64), profileVersion='b'.repeat(64), seconds=1800000000;
 const input={challengeId,legacyProof:'synthetic-legacy-proof-01'};
 const request={cookie:'synthetic-yandex-session-cookie'};
 const source={challengeId,userId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',profileVersion,verifiedAt:seconds-30,
  authUser:{deletedAt:null,bannedUntil:null,isAnonymous:false,checkedAt:seconds-30}};
 const target={challengeId,issuer:'https://login.yandex.ru',subject:'123456789',verifiedAt:seconds-20};
 const calls=[];
 const options={now:()=>seconds*1000,verifyLegacyProof:async(token,c)=>token===input.legacyProof&&c===challengeId?source:null,
  verifyYandexProof:async(req,c)=>req===request&&c===challengeId?target:null,
  repository:{async linkVerifiedAccount(args){calls.push(args);return {ok:true,code:'LINKED'};}}};
 return {input,request,source,target,options,calls,seconds};
};
const cases = [
  ["accepts two fresh independently verified proofs", ()=>{}, true],
  ["rejects unverified old account", f=>f.options.verifyLegacyProof=async()=>null, false],
  ["rejects unverified Yandex identity", f=>f.options.verifyYandexProof=async()=>null, false],
  ["rejects stale old proof", f=>f.source.verifiedAt=f.seconds-301, false],
  ["rejects stale target proof", f=>f.target.verifiedAt=f.seconds-301, false],
  ["rejects future verification time", f=>f.target.verifiedAt=f.seconds+1, false],
  ["rejects incorrect source challenge", f=>f.source.challengeId='c'.repeat(64), false],
  ["rejects incorrect target challenge", f=>f.target.challengeId='c'.repeat(64), false],
  ["rejects wrong provider", f=>f.target.issuer='https://synthetic.invalid', false],
  ["rejects invalid provider subject", f=>f.target.subject='user@invalid', false],
  ["rejects deleted source account", f=>f.source.authUser.deletedAt='2026-01-01T00:00:00Z', false],
  ["rejects source account with active ban", f=>f.source.authUser.bannedUntil='2027-02-01T00:00:00Z', false],
  ["accepts source account with expired ban", f=>f.source.authUser.bannedUntil='2026-01-01T00:00:00Z', true],
  ["rejects anonymous source account", f=>f.source.authUser.isAnonymous=true, false],
  ["rejects missing source status timestamp", f=>delete f.source.authUser.checkedAt, false],
  ["rejects stale source status timestamp", f=>f.source.authUser.checkedAt=f.seconds-301, false],
  ["rejects malformed source ban timestamp", f=>f.source.authUser.bannedUntil='soon', false],
  ["rejects extra auth status fields", f=>f.source.authUser.email='synthetic@example.invalid', false],
  ["rejects extra source proof fields", f=>f.source.eligible=true, false],
  ["rejects unversioned profile", f=>f.source.profileVersion='unknown', false],
  ["rejects invalid source UUID", f=>f.source.userId='forged', false],
  ["rejects client-supplied role", f=>f.input.role='school_admin', false],
  ["rejects a client-supplied Yandex proof token", f=>f.input.yandexProof='synthetic-yandex-proof-01', false],
  ["rejects malformed challenge", f=>f.input.challengeId='bad', false],
  ["fails closed on proof adapter error", f=>f.options.verifyLegacyProof=async()=>{throw Error('private');}, false],
  ["rejects using the same verifier twice", f=>f.options.verifyYandexProof=f.options.verifyLegacyProof, false]
];
for(const [name,mutate,ok] of cases) test(name,async()=>{const f=fixture();mutate(f);const result=await createLegacyAccountLinkService(f.options).link(f.input,f.request);assert.deepEqual(result,ok?{ok:true,code:'LINKED'}:{ok:false,code:'LINK_UNAVAILABLE'});assert.equal(f.calls.length,ok?1:0);if(ok)assert.deepEqual(f.calls[0],{challengeId:f.input.challengeId,legacyUserId:f.source.userId,profileVersion:f.source.profileVersion,issuer:f.target.issuer,subject:f.target.subject});});

test('repository conflict cannot overwrite a profile', async()=>{
  const f=fixture();
  f.options.repository.linkVerifiedAccount=async()=>({ok:false,code:'IDENTITY_EXISTS',privateValue:'do not expose'});
  assert.deepEqual(await createLegacyAccountLinkService(f.options).link(f.input,f.request),{ok:false,code:'LINK_UNAVAILABLE'});
});
test('repository error is not leaked', async()=>{
  const f=fixture();
  f.options.repository.linkVerifiedAccount=async()=>{throw Error('private data');};
  assert.deepEqual(await createLegacyAccountLinkService(f.options).link(f.input,f.request),{ok:false,code:'LINK_UNAVAILABLE'});
});
test('missing repository fails closed', async()=>{
  const f=fixture();delete f.options.repository;
  const service=createLegacyAccountLinkService(f.options);
  assert.equal(service.available,false);
  assert.deepEqual(await service.link(f.input,f.request),{ok:false,code:'LINK_UNAVAILABLE'});
});

test('accepts independently verified proofs at the exact five-minute freshness boundary',async()=>{
 const f=fixture();
 f.source.verifiedAt=f.seconds-300;
 f.target.verifiedAt=f.seconds-300;
 assert.deepEqual(await createLegacyAccountLinkService(f.options).link(f.input,f.request),{ok:true,code:'LINKED'});
 assert.equal(f.calls.length,1);
});

test('clock failure prevents account-link repository writes',async()=>{
 const f=fixture();f.options.now=()=>{throw Error('synthetic clock failure');};
 assert.deepEqual(await createLegacyAccountLinkService(f.options).link(f.input,f.request),{ok:false,code:'LINK_UNAVAILABLE'});
 assert.equal(f.calls.length,0);
});
