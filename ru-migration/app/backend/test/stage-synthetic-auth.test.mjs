import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createStageSyntheticAuth, STAGE_ISSUER } from '../auth/stage-synthetic-auth.mjs';
import { createStageLoginHandler, createStagingServer, verifyStageSyntheticProfiles } from '../staging-server.mjs';

const marker = 'a'.repeat(32), secret = 'b'.repeat(43);

test('synthetic cookies are scoped, signed, short lived and cannot select arbitrary identities', () => {
  let time = 1700000000000;
  const auth = createStageSyntheticAuth({ marker, secret, now: () => time });
  const cookie = auth.issue('admin').split(';')[0];
  assert.match(auth.issue('student'), /Secure; HttpOnly; SameSite=Lax/);
  assert.throws(() => auth.issue('school_admin'));
  const identity = auth.authenticate({ headers: { cookie } });
  assert.equal(identity.issuer, STAGE_ISSUER);
  assert.equal(identity.subject, marker + ':admin');
  assert.match(identity.session_binding, /^[a-f0-9]{64}$/);
  assert.equal(auth.authenticate({ headers: { cookie: cookie + '; ' + cookie } }), null);
  const other = createStageSyntheticAuth({ marker: 'c'.repeat(32), secret, now: () => time });
  assert.equal(other.authenticate({ headers: { cookie } }), null);
  const wrongKey = createStageSyntheticAuth({ marker, secret: 'd'.repeat(43), now: () => time });
  assert.equal(wrongKey.authenticate({ headers: { cookie } }), null);
  time += 15*60*1000;
  assert.equal(auth.authenticate({ headers: { cookie } }), null);
});

test('staging synthetic login uses the access gate and revokes a real session before switching', async () => {
  const syntheticAuth = createStageSyntheticAuth({ marker, secret });
  let revoked = 0, failLogout = false;
  const handler = createStageLoginHandler({ syntheticAuth,
    authApi: async req => {
      assert.equal(req.url, '/auth/yandex/logout'); revoked++;
      return { status: failLogout ? 503 : 204, headers: { 'set-cookie': '__Host-fam_ru_session=; Max-Age=0; Path=/; Secure' } };
    },
    application: (req,res) => { res.end(JSON.stringify(syntheticAuth.authenticate(req))); },
  });
  const origin = 'https://stage.example.test', token = 'z'.repeat(43);
  const server = createStagingServer({ origin, accessToken: token, handler });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const basic = 'Basic ' + Buffer.from('demo:' + token).toString('base64');
  const call = (path, { method='GET', headers={}, body='' } = {}) => new Promise((resolve,reject) => {
    const req=request({host:'127.0.0.1',port:server.address().port,path,method,
      headers:{host:'stage.example.test',authorization:basic,...headers}},res=>{
      let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,text}));
    });req.on('error',reject);req.end(body);
  });
  const post = { method:'POST', headers:{origin,'content-type':'application/x-www-form-urlencoded'}, body:'role=admin' };
  try {
    assert.equal((await call('/staging')).status,200);
    assert.equal((await call('/staging/session',{...post,headers:{...post.headers,origin:'https://other.test'}})).status,403);
    assert.equal((await call('/staging/session',{...post,body:'role=admin&role=student'})).status,400);
    assert.equal(revoked,0);
    failLogout=true;
    assert.equal((await call('/staging/session',post)).status,503);
    failLogout=false;
    const login=await call('/staging/session',post);
    assert.equal(login.status,303);assert.equal(login.headers.location,'/');
    const cookie=login.headers['set-cookie'].find(x=>x.startsWith('__Host-volna_stage=')).split(';')[0];
    const current=await call('/',{headers:{cookie}});
    assert.equal(JSON.parse(current.text).subject,marker+':admin');
    const logout=await call('/auth/yandex/logout',{method:'POST',headers:{origin,cookie}});
    assert.equal(logout.status,204);assert.match(logout.headers['set-cookie'][0],/Max-Age=0/);
    const switchLogin=await call('/auth/yandex/start',{headers:{cookie}});
    assert.equal(switchLogin.status,303);assert.match(switchLogin.headers['set-cookie'][0],/Max-Age=0/);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('staging refuses missing or mismatched fixture roles', async () => {
  await assert.rejects(verifyStageSyntheticProfiles(async()=>[[]],marker),/MISMATCH/);
  const sql=async (_strings,_issuer,subject)=>[[{school_id:'synthetic-stage-'+marker,active:true,
    role:subject.endsWith(':admin')?'school_admin':subject.endsWith(':council')?'council_member':'student'}]];
  await verifyStageSyntheticProfiles(sql,marker);
});
