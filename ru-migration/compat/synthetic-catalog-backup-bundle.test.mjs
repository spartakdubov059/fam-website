import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {sealSyntheticCatalogBundle,decodeSyntheticCatalogBundle,restoreSyntheticCatalogBundle} from './synthetic-catalog-backup-bundle.mjs';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';

test('bundle rejects partial plans and invalid input before touching storage',async()=>{
  let touched=false;
  const access=()=>{touched=true;throw Error('unexpected access');};
  assert.equal((await sealSyntheticCatalogBundle({plans:[],key:randomBytes(32),mediaStore:{get:access}})).ok,false);
  assert.equal((await restoreSyntheticCatalogBundle({sql:access,runId:'invalid',readObject:access,putIfAbsent:access})).ok,false);
  assert.equal(touched,false);
});
test('bundle purpose is authenticated and damaged or malformed archives fail closed',()=>{
  const key=randomBytes(32),sealed=sealSyntheticBackup(Buffer.from('{"version":1}'),key,'bundle');
  assert.equal(sealed.ok,true);
  assert.equal(openSyntheticBackup(sealed.bytes,key,'records').ok,false);
  assert.equal(decodeSyntheticCatalogBundle({...sealed,key,sha256:'0'.repeat(64)}).code,'CATALOG_BUNDLE_DIGEST_MISMATCH');
  const sha256=createHash('sha256').update(sealed.bytes).digest('hex');
  assert.equal(decodeSyntheticCatalogBundle({...sealed,key,sha256}).code,'INVALID_CATALOG_BUNDLE_FORMAT');
  assert.equal(decodeSyntheticCatalogBundle({...sealed,key:randomBytes(32),sha256}).ok,false);
});
