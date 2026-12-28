import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPostboxContextAdapter } from '../auth/postbox-context.mjs';

test('container Postbox context reads only a private rotating token for mail routes', async () => {
  const dir=await mkdtemp(join(tmpdir(),'volna-postbox-test-')), file=join(dir,'token');
  try {
    assert.throws(()=>createPostboxContextAdapter({tokenFile:'relative'}));
    await writeFile(file,'synthetic-token-first',{mode:0o600});
    const wrap=createPostboxContextAdapter({tokenFile:file});
    assert.equal(await wrap.hasCredential(),true);
    assert.equal(await createPostboxContextAdapter().hasCredential(),false);
    assert.equal(await createPostboxContextAdapter().hasCredential({token:{access_token:'synthetic-context-token'}}),true);
    const handler=wrap(async (req,context)=>context?.token?.access_token ?? null);
    const mail={method:'POST',url:'/api/v1/me/step-up/email'};
    assert.equal(await handler(mail),'synthetic-token-first');
    await writeFile(file,'synthetic-token-second');
    assert.equal(await handler(mail),'synthetic-token-second');
    assert.equal(await handler(mail,{token:{access_token:'platform-token'}}),'platform-token');
    assert.equal(await handler({method:'GET',url:mail.url}),null);
    assert.equal(await handler({method:'POST',url:'/api/v1/listings'}),null);
    await chmod(file,0o644);
    assert.equal(await wrap.hasCredential(),false);
    assert.equal(await handler(mail),null);
    const link=join(dir,'link'); await symlink(file,link);
    assert.equal(await createPostboxContextAdapter({tokenFile:link})(async (_,ctx)=>ctx)(mail),null);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('opt-in Yandex workload identity is cached, refreshed and limited to mail routes', async () => {
  let time = 0, calls = 0;
  const metadataFetch = async (url, options) => {
    calls++;
    assert.equal(url, 'http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token');
    assert.equal(options.headers['Metadata-Flavor'], 'Google');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ access_token: 'synthetic-workload-token-' + calls, expires_in: 120 }) };
  };
  assert.throws(() => createPostboxContextAdapter({ tokenFile: '/private/token', useYandexMetadata: true }));
  const wrap = createPostboxContextAdapter({ useYandexMetadata: true, metadataFetch, now: () => time });
  const handler = wrap(async (_, ctx) => ctx?.token?.access_token ?? null);
  const mail = { method: 'POST', url: '/api/v1/profile-requests/email-verification' };
  assert.equal(await handler({ method: 'GET', url: mail.url }), null);
  assert.equal(calls, 0);
  const results = await Promise.all([wrap.hasCredential(), handler(mail), handler(mail)]);
  assert.deepEqual(results, [true, 'synthetic-workload-token-1', 'synthetic-workload-token-1']);
  assert.equal(calls, 1);
  time = 60001;
  assert.equal(await handler(mail), 'synthetic-workload-token-2');
  assert.equal(await handler(mail, { token: { access_token: 'platform-token' } }), 'platform-token');
  assert.equal(calls, 2);
});

test('unavailable or malformed metadata never supplies a mail credential', async () => {
  for (const metadataFetch of [
    async () => { throw Error('unavailable'); },
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => ({ access_token: 'short', expires_in: 3600 }) }),
    async () => ({ ok: true, json: async () => ({ access_token: 'synthetic-workload-token', expires_in: 10 }) }),
  ]) {
    const wrap = createPostboxContextAdapter({ useYandexMetadata: true, metadataFetch });
    assert.equal(await wrap.hasCredential(), false);
    assert.equal(await wrap(async (_, ctx) => ctx)( { method: 'POST', url: '/api/v1/me/step-up/email' }), null);
  }
});
