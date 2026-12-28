import test from 'node:test';
import assert from 'node:assert/strict';
import { compareMediaAudits } from '../media/compare-media-audits.mjs';
test('restoration requires matching valid media audits', () => {
  const a = {ok:true,objects:2,referenced_objects:1,content_sha256:'a'.repeat(64)};
  assert.equal(compareMediaAudits(a,a).ok,true);
  assert.equal(compareMediaAudits(a,{...a,objects:3}).ok,false);
  assert.equal(compareMediaAudits(a,{...a,content_sha256:'b'.repeat(64)}).ok,false);
  assert.equal(compareMediaAudits(a,{...a,ok:false}).ok,false);
});
