import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {linkedPlanDigest,encodeLinkedBackup} from './linked-backup-json.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');

test('incremental v1 encoding preserves historical bytes and digest',()=>{
  const names=['profiles','messages'];
  const plans=[{rows:[{text:'Привет 👋',value:null}]},{rows:[{text:'строка\\n\"'}]}];
  const digest=hash(JSON.stringify(['fam-ru-linked-rehearsal-v1',names,plans]));
  assert.equal(linkedPlanDigest(names,plans),digest);
  const old=Buffer.from(JSON.stringify({version:1,manifest_digest:digest,plans}));
  const encoded=encodeLinkedBackup(plans,digest,old.length);
  assert.deepEqual(encoded.bytes,old);
  assert.equal(encoded.sha256,hash(old));
  assert.equal(encodeLinkedBackup(plans,digest,old.length-1),null);
});

test('empty arrays and JSON array null entries keep their original representation',()=>{
  for(const plans of [[],[undefined,null,false]]) {
    assert.equal(linkedPlanDigest([],plans),hash(JSON.stringify(['fam-ru-linked-rehearsal-v1',[],plans])));
    assert.deepEqual(JSON.parse(encodeLinkedBackup(plans,'digest',4096).bytes).plans,JSON.parse(JSON.stringify(plans)));
  }
});
