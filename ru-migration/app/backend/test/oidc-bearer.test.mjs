import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { createOidcBearerAuthenticator } from '../auth/oidc-bearer.mjs';
const issuer = 'https://id.example.test';
const audience = 'fam-ru-test';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'synthetic-key', alg: 'RS256', use: 'sig' };
function token(claims, alg = 'RS256') {
  const enc = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const input = `${enc({ alg, kid: 'synthetic-key' })}.${enc(claims)}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}
function request(jwt) { return new Request('https://app.example.test/api', { headers: { authorization: `Bearer ${jwt}` } }); }
test('accepts a valid issuer/audience token and returns identity without role claims', async () => {
  const auth = createOidcBearerAuthenticator({ issuer, audience, jwksUri: `${issuer}/jwks`, fetchImpl: async () => Response.json({ keys: [jwk] }), clock: () => 2_000_000_000_000 });
  const claims = { iss: issuer, aud: audience, sub: 'synthetic-subject', exp: 2_000_000_1000, iat: 2_000_000_000, auth_time: 2_000_000_000, role: 'school_admin' };
  assert.deepEqual(await auth(request(token(claims))), { subject: 'synthetic-subject', issuer, authenticated_at: 2_000_000_000 });
  assert.equal((await auth(request(token(claims))).then(x => x)).role, undefined);
  const withoutAuthTime = { iss: issuer, aud: audience, sub: 'synthetic-subject', exp: 2_000_000_1000, iat: 2_000_000_000 };
  const unauthenticatedTimeIdentity = await auth(request(token(withoutAuthTime)));
  assert.equal(unauthenticatedTimeIdentity.authenticated_at, null);
});
test('rejects expired, wrong audience and non-RS256 tokens', async () => {
  const auth = createOidcBearerAuthenticator({ issuer, audience, jwksUri: `${issuer}/jwks`, fetchImpl: async () => Response.json({ keys: [jwk] }), clock: () => 2_000_000_000_000 });
  assert.equal(await auth(request(token({ iss: issuer, aud: audience, sub: 'u', exp: 1, iat: 2_000_000_000 }))), null);
  assert.equal(await auth(request(token({ iss: issuer, aud: 'other', sub: 'u', exp: 2_000_000_1000, iat: 2_000_000_000 }))), null);
  assert.equal(await auth(request(token({ iss: issuer, aud: audience, sub: 'u', exp: 2_000_000_1000, iat: 2_000_000_000 }, 'none'))), null);
});
test('requires a valid issued-at claim and rejects a token issued in the future', async () => {
  const auth = createOidcBearerAuthenticator({ issuer, audience, jwksUri: `${issuer}/jwks`, fetchImpl: async () => Response.json({ keys: [jwk] }), clock: () => 2_000_000_000_000 });
  const base = { iss: issuer, aud: audience, sub: 'synthetic-subject', exp: 2_000_000_1000 };
  assert.equal(await auth(request(token(base))), null);
  assert.equal(await auth(request(token({ ...base, iat: 2_000_000_006 }))), null);
  assert.deepEqual(await auth(request(token({ ...base, iat: 2_000_000_000 }))), {
    subject: 'synthetic-subject', issuer, authenticated_at: null,
  });
});
test('rejects malformed or future not-before claims', async () => {
  const auth = createOidcBearerAuthenticator({ issuer, audience, jwksUri: `${issuer}/jwks`, fetchImpl: async () => Response.json({ keys: [jwk] }), clock: () => 2_000_000_000_000 });
  const base = { iss: issuer, aud: audience, sub: 'synthetic-subject', exp: 2_000_000_1000, iat: 2_000_000_000 };
  for (const nbf of [null, '2000000000', Number.NaN, Infinity, 2_000_000_006]) {
    assert.equal(await auth(request(token({ ...base, nbf }))), null, `nbf=${String(nbf)} must be rejected`);
  }
  assert.deepEqual(await auth(request(token({ ...base, nbf: 2_000_000_000 }))), {
    subject: 'synthetic-subject', issuer, authenticated_at: null,
  });
});
test('rejects untrusted extra audiences and an azp for another client', async () => {
  const auth = createOidcBearerAuthenticator({ issuer, audience, jwksUri: `${issuer}/jwks`, fetchImpl: async () => Response.json({ keys: [jwk] }), clock: () => 2_000_000_000_000 });
  const base = { iss: issuer, sub: 'synthetic-subject', exp: 2_000_000_1000, iat: 2_000_000_000 };
  assert.deepEqual(await auth(request(token({ ...base, aud: [audience] }))), {
    subject: 'synthetic-subject', issuer, authenticated_at: null,
  });
  assert.deepEqual(await auth(request(token({ ...base, aud: audience, azp: audience }))), {
    subject: 'synthetic-subject', issuer, authenticated_at: null,
  });
  assert.equal(await auth(request(token({ ...base, aud: [audience, 'untrusted-client'], azp: audience }))), null);
  assert.equal(await auth(request(token({ ...base, aud: audience, azp: 'another-client' }))), null);
});
test('does not trust unknown keys or fetch from non-HTTPS remote JWKS', async () => {
  const auth = createOidcBearerAuthenticator({ issuer, audience, jwksUri: `${issuer}/jwks`, fetchImpl: async () => Response.json({ keys: [] }), clock: () => 2_000_000_000_000 });
  assert.equal(await auth(request(token({ iss: issuer, aud: audience, sub: 'u', exp: 2_000_000_1000, iat: 2_000_000_000 }))), null);
  assert.throws(() => createOidcBearerAuthenticator({ issuer, audience, jwksUri: 'http://evil.example/jwks' }));
  assert.throws(() => createOidcBearerAuthenticator({ issuer, audience, jwksUri: 'ftp://localhost/jwks' }));
});

test('JWKS requests cannot redirect to another key source', async()=>{
  let options;
  const auth=createOidcBearerAuthenticator({issuer,audience,jwksUri:issuer+'/jwks',
    clock:()=>2_000_000_000_000,fetchImpl:async(_url,init)=>{options=init;throw Error('redirect rejected');}});
  const claims={iss:issuer,aud:audience,sub:'synthetic',exp:2_000_000_1000,iat:2_000_000_000};
  assert.equal(await auth(request(token(claims))),null);
  assert.equal(options.redirect,'error');
});

test('a redirected JWKS cannot authenticate a token using the destination key',async t=>{
  let destinationRequests=0;
  const server=createServer((req,res)=>{
    if(req.url==='/jwks'){res.writeHead(302,{location:'/other'});return res.end();}
    destinationRequests++;res.setHeader('content-type','application/json');res.end(JSON.stringify({keys:[jwk]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const auth=createOidcBearerAuthenticator({issuer,audience,jwksUri:'http://127.0.0.1:'+server.address().port+'/jwks',
    clock:()=>2_000_000_000_000});
  const claims={iss:issuer,aud:audience,sub:'synthetic',exp:2_000_000_1000,iat:2_000_000_000};
  assert.equal(await auth(request(token(claims))),null);
  assert.equal(destinationRequests,0);
});
