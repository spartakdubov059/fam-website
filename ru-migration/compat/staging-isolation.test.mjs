import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyStagingInstance, origin } from './local-staging/staging-config.mjs';

test('staging checks reject an absent or mismatched run ID before executing checks', async () => {
  const previousId = process.env.FAM_RU_STAGING_RUN_ID;
  const previousFetch = globalThis.fetch;
  let requests = 0;
  try {
    delete process.env.FAM_RU_STAGING_RUN_ID;
    globalThis.fetch = async url => {
      requests++;
      assert.equal(url, origin + '/local-ready');
      return new Response('different-instance');
    };
    await assert.rejects(verifyStagingInstance(), /unique staging run ID/);
    assert.equal(requests, 0);
    process.env.FAM_RU_STAGING_RUN_ID = 'a'.repeat(32);
    await assert.rejects(verifyStagingInstance(), /different staging instance/);
    globalThis.fetch = async () => new Response(process.env.FAM_RU_STAGING_RUN_ID);
    await verifyStagingInstance();
  } finally {
    globalThis.fetch = previousFetch;
    if (previousId === undefined) delete process.env.FAM_RU_STAGING_RUN_ID;
    else process.env.FAM_RU_STAGING_RUN_ID = previousId;
  }
});
