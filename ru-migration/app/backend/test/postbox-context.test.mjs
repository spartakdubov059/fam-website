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
