import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { SYNTHETIC_CATALOG_STEP_NAMES, decodeSyntheticLinkedBackup, MAX_SYNTHETIC_RECORD_PARTS_BYTES } from './synthetic-linked-rehearsal.mjs';
import { sealSyntheticBackup } from './synthetic-backup-encryption.mjs';
import { openSyntheticRecordParts, sealSyntheticRecordParts } from './synthetic-record-parts.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
test('large record format is restored from authenticated parts and rejects missing parts', async () => {
  // Format fixture only. The sealing API separately requires a verified YDB rehearsal.
  const plans = SYNTHETIC_CATALOG_STEP_NAMES.map(name=>({name,synthetic:'x'.repeat(420000)}));
  const manifest_digest = hash(JSON.stringify(['fam-ru-linked-rehearsal-v1',SYNTHETIC_CATALOG_STEP_NAMES,plans]));
  const records = Buffer.from(JSON.stringify({version:1,manifest_digest,plans}));
  assert.ok(records.length>8*1024*1024);
  assert.equal(decodeSyntheticLinkedBackup(records,hash(records)).ok,false);
  assert.equal(decodeSyntheticLinkedBackup(records,hash(records),{maxBytes:MAX_SYNTHETIC_RECORD_PARTS_BYTES}).ok,true);
  const key=randomBytes(32), store=new Map(), parts=[], chunk=4*1024*1024;
  for(let offset=0;offset<records.length;offset+=chunk){
    const sealed=sealSyntheticBackup(records.subarray(offset,offset+chunk),key,'media');
    const sha=hash(sealed.bytes);store.set(sha,sealed.bytes);parts.push(sha);
  }
  const root=sealSyntheticBackup(Buffer.from(JSON.stringify({version:1,size:records.length,
    records_sha256:hash(records),parts})),key,'media');
  const options={...root,sha256:hash(root.bytes),key,readPart:async sha=>store.get(sha)??null};
  const restored=await openSyntheticRecordParts(options);
  assert.equal(restored.ok,true);
  assert.deepEqual(restored.bytes,records);
  store.set(parts[0],Buffer.alloc(store.get(parts[0]).length));
  assert.equal((await openSyntheticRecordParts(options)).ok,false);
  let touched=false;
  assert.equal((await sealSyntheticRecordParts({}, {key,putPartIfAbsent:async()=>{touched=true;},
    readPart:async()=>null})).ok,false);
  assert.equal(touched,false);
});
