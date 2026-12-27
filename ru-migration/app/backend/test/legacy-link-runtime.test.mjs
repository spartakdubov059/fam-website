import test from 'node:test';
import assert from 'node:assert/strict';
import { createLegacyLinkRuntime } from '../services/legacy-link-runtime.mjs';

const sql=Object.assign(()=>{throw Error('unexpected query');},{begin(){throw Error('unexpected transaction');}});
const config={FAM_RU_LEGACY_LINK_ENABLED:'1',FAM_RU_LEGACY_LINK_ISSUER:'https://synthetic.supabase.co/auth/v1',
  FAM_RU_LEGACY_LINK_DATABASE_URL:'postgresql://synthetic:synthetic@127.0.0.1/synthetic',
  FAM_RU_YANDEX_REDIRECT_URI:'https://example.test/auth/yandex/callback'};
const dependencies={sql,authenticate:async()=>null,stepUpCookie:{read:()=>null}};

test('legacy linking is disabled unless explicitly enabled',()=>{
  assert.equal(createLegacyLinkRuntime({env:{},Pool:class {constructor(){throw Error('unexpected pool');}}}),null);
});
test('legacy linking rejects incomplete or unsafe source configuration',()=>{
  for(const changes of [{FAM_RU_LEGACY_LINK_ISSUER:'https://attacker.example/auth/v1'},
    {FAM_RU_LEGACY_LINK_ISSUER:'http://synthetic.supabase.co/auth/v1'},
    {FAM_RU_LEGACY_LINK_DATABASE_URL:'postgresql://u:p@localhost/db?sslmode=disable'},
    {FAM_RU_YANDEX_REDIRECT_URI:'http://example.test/auth/yandex/callback'}])
    assert.throws(()=>createLegacyLinkRuntime({...dependencies,env:{...config,...changes}}),/configuration required/);
  assert.throws(()=>createLegacyLinkRuntime({...dependencies,env:{FAM_RU_LEGACY_LINK_ENABLED:'1'}}),/configuration required/);
});
test('enabled runtime requires TLS and opens no connection at construction',async()=>{
  let options,closed=false;
  class Pool {constructor(input){options=input;}on(){}async connect(){throw Error('unexpected connection');}async end(){closed=true;}}
  const runtime=createLegacyLinkRuntime({...dependencies,env:config,Pool,fetchImpl:()=>{throw Error('unexpected fetch');}});
  assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.max,2);
  assert.equal(typeof runtime.handle,'function');await runtime.close();assert.equal(closed,true);
});
test('secret keys cannot be published to the browser',()=>{
  class Pool {on(){}async connect(){}async end(){}}
  for(const key of ['sb_secret_'+ 'a'.repeat(30), 'x.'+Buffer.from(JSON.stringify({role:'service_role',ref:'synthetic'})).toString('base64url')+'.x'])
    assert.throws(()=>createLegacyLinkRuntime({...dependencies,env:{...config,FAM_RU_LEGACY_LINK_PUBLIC_KEY:key},Pool}),/public source key required/);
  const runtime=createLegacyLinkRuntime({...dependencies,env:{...config,FAM_RU_LEGACY_LINK_PUBLIC_KEY:'sb_publishable_'+ 'a'.repeat(30)},Pool});
  assert.equal(runtime.publicConfig.publicKey,'sb_publishable_'+ 'a'.repeat(30));
});
