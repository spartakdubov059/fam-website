import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHandler} from '../../prototypes/auth/wave-auth.mjs';
import transport from '../../fam-auth-network.js';

test('transport and real proxy use only synthetic upstream without replay', async () => {
 const accounts = new Map();
 let signups = 0, drop = false;
 const handler = createHandler(async (target, init) => {
  const url = new URL(target);
  assert.equal(url.pathname.startsWith('/auth/v1/'), true);
  const op = url.pathname.split('/').at(-1);
  if (op === 'settings') return Response.json({external:{},disable_signup:false});
  const body = init.body ? JSON.parse(new TextDecoder().decode(init.body)) : {};
  if (op === 'signup') {
   signups++;
   accounts.set(body.email,body.password);
   return Response.json({user:{email:body.email}});
  }
  if (op === 'token') return accounts.get(body.email) === body.password
   ? Response.json({access_token:'synthetic'}) : Response.json({}, {status:400});
  return Response.json({}, {status:404});
 });
 const server = createServer(async (req,res) => {
  try {
   const chunks = [];
   for await (const chunk of req) chunks.push(chunk);
   const response = await handler(new Request('http://127.0.0.1'+req.url, {
    method:req.method, headers:req.headers,
    ...(['POST','PUT'].includes(req.method) ? {body:Buffer.concat(chunks)} : {})
   }));
   if (drop && req.url.startsWith('/wave-auth/signup')) { drop = false; res.destroy(); return; }
   res.writeHead(response.status,Object.fromEntries(response.headers));
   res.end(Buffer.from(await response.arrayBuffer()));
  } catch { res.writeHead(500).end(); }
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 try {
  const origin = 'http://127.0.0.1:'+server.address().port;
  const direct = 'https://example.test';
  const auth = transport.createAuthTransport({
   pageOrigin:'https://spartakdubov059.github.io', supabaseUrl:direct,
   proxyOrigin:origin, publishableKey:'synthetic',
   fetchImpl:(url,init) => {
    if (String(url).startsWith(direct)) throw new TypeError('synthetic outage');
    assert.ok(String(url).startsWith(origin));
    return fetch(url,init);
   }
  });
  const post = body => ({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const credentials = {email:'test@example.test',password:'synthetic-password'};
  assert.equal((await auth(direct+'/auth/v1/signup',post(credentials))).status,200);
  const login = await auth(direct+'/auth/v1/token?grant_type=password',post(credentials));
  assert.equal((await login.json()).access_token,'synthetic');
  drop = true;
  await assert.rejects(auth(direct+'/auth/v1/signup',post({...credentials,email:'lost@example.test'})));
  assert.equal(signups,2);
  assert.equal(accounts.size,2);
 } finally { await new Promise(resolve => server.close(resolve)); }
});
