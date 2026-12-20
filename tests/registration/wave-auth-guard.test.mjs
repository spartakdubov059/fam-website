import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createGuardedHandler} from '../../netlify/functions/wave-auth.mjs';
import {createHandler} from '../../prototypes/auth/wave-auth.mjs';

test('non production and disabled environments never call upstream', async () => {
 let calls = 0;
 for (const env of [{}, {CONTEXT:'deploy-preview',FAM_AUTH_PROXY_ENABLED:'true'}, {CONTEXT:'production'}]) {
  const handler = createGuardedHandler(env, () => { calls++; });
  const response = await handler(new Request('https://local.test/wave-auth/settings'));
  assert.equal(response.status,404);
  assert.match(response.headers.get('cache-control'),/no-store/);
 }
 assert.equal(calls,0);
});

test('proxy validates routes and CORS and handles upstream failure locally', async () => {
 let calls = 0;
 const handler = createHandler(async () => { calls++; throw Error('offline'); }, 20);
 const req = (path, method, headers = {}) => new Request('https://local.test'+path,{method,headers});
 assert.equal((await handler(req('/wave-auth/settings','GET',{origin:'https://invalid.test'}))).status,403);
 assert.equal((await handler(req('/wave-auth/recover','POST'))).status,404);
 assert.equal((await handler(req('/wave-auth/signup','GET'))).status,405);
 assert.equal((await handler(req('/wave-auth/signup?redirect_to=https://invalid.test','POST'))).status,400);
 const preflight = await handler(req('/wave-auth/signup','OPTIONS',{origin:'https://famru.netlify.app','access-control-request-method':'POST'}));
 assert.equal(preflight.status,204);
 assert.equal(calls,0);
 const response = await handler(req('/wave-auth/settings','GET',{origin:'https://famru.netlify.app'}));
 assert.equal(response.status,502);
 assert.match(response.headers.get('cache-control'),/no-store/);
 assert.equal(calls,1);
});

test('upstream timeout is bounded even when fetch ignores abort', async () => {
 const handler = createHandler(() => new Promise(() => {}), 10);
 assert.equal((await handler(new Request('https://local.test/wave-auth/settings'))).status,502);
});
