import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from '../../prototypes/auth/wave-auth.mjs';
const origin='https://spartakdubov059.github.io';
const base='https://famru.netlify.app/wave-auth/';
test('allowed requests forward only required headers and never cache', async()=>{
 let seen; const h=createHandler(async (u,i)=>{seen={u:String(u),i}; return Response.json({ok:true},{headers:{'cache-control':'public'}})});
 const res=await h(new Request(base+'signup?redirect_to=https%3A%2F%2Ffamru.netlify.app%2F',{method:'POST',headers:{origin,apikey:'synthetic','content-type':'application/json','x-extra':'do-not-forward'},body:'{"password":"synthetic"}'}));
 assert.equal(res.status,200); assert.equal(res.headers.get('access-control-allow-origin'),origin); assert.match(res.headers.get('cache-control'),/no-store/); assert.equal(seen.i.headers.get('x-extra'),null); assert.equal(seen.i.redirect,'error');
});
test('reject forbidden paths methods origins and sensitive query without upstream request', async()=>{
 let calls=0; const h=createHandler(async()=>{calls++;return Response.json({})});
 for(const [path,opts,code] of [['verify?token=synthetic',{},404],['signup?password=synthetic',{method:'POST'},400],['signup',{method:'GET'},405],['settings',{headers:{origin:'https://evil.example'}},403],['token?grant_type=magiclink',{method:'POST'},400]]) assert.equal((await h(new Request(base+path,opts))).status,code);
 assert.equal(calls,0);
});
test('CORS preflight allows only explicit headers and operations',async()=>{
 const h=createHandler(); let res=await h(new Request(base+'token',{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'apikey, authorization, content-type'}}));assert.equal(res.status,204); assert.equal(res.headers.get('access-control-allow-origin'),origin);
 res=await h(new Request(base+'token',{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'x-unapproved'}}));assert.equal(res.status,403);
});
test('timeout and upstream exceptions return sanitized errors',async()=>{
 const h=createHandler((u,i)=>new Promise((resolve,reject)=>i.signal.addEventListener('abort',()=>reject(Error('synthetic secret')))),10);
 const res=await h(new Request(base+'signup',{method:'POST',body:'{}'}));assert.equal(res.status,502);assert.doesNotMatch(await res.text(),/secret/);
});
