import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyYandexVersionBinding } from './yandex-version-binding.mjs';

const expected = { functionId:'a'.repeat(20), versionId:'b'.repeat(20), tag:'reviewed-123',
  serviceAccountId:'c'.repeat(20), entrypoint:'index.handler' };
const observed = { id:expected.versionId, functionId:expected.functionId, tags:[expected.tag],
  serviceAccountId:expected.serviceAccountId, entrypoint:expected.entrypoint, status:'ACTIVE' };

test('a matching tag is evidence only and never authorizes deployment', () => {
  assert.deepEqual(verifyYandexVersionBinding(expected, observed),
    { ok:true, code:'VERSION_BINDING_MATCHED', deployment_authorized:false });
});
test('rejects reassigned tags, wrong functions, principals and incomplete versions', () => {
  for (const change of [{ id:'d'.repeat(20) }, { functionId:'d'.repeat(20) }, { tags:[] },
    { serviceAccountId:'d'.repeat(20) }, { entrypoint:'timer.handler' }, { status:'CREATING' }]) {
    assert.equal(verifyYandexVersionBinding(expected, { ...observed, ...change }).ok, false);
  }
  for (const tag of ['$latest', '', 'bad\nvalue'])
    assert.equal(verifyYandexVersionBinding({ ...expected, tag }, observed).code, 'INVALID_VERSION_BINDING');
});
