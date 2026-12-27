import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {SYNTHETIC_CATALOG_STEP_NAMES,MAX_SYNTHETIC_RECORD_PARTS_BYTES,restoreSyntheticLinkedBackup} from './synthetic-linked-rehearsal.mjs';
import {linkedPlanDigest,encodeLinkedBackup} from './linked-backup-json.mjs';
import {restoreSyntheticCatalogBackup} from './synthetic-catalog-rehearsal.mjs';

test('large catalog restore honors the explicit bounded format and still rejects invalid plans',async()=>{
  // Format fixture, deliberately invalid as an import plan. No database is touched.
  const plans=SYNTHETIC_CATALOG_STEP_NAMES.map(name=>({name,synthetic:'x'.repeat(350000)}));
  const digest=linkedPlanDigest(SYNTHETIC_CATALOG_STEP_NAMES,plans);
  const encoded=encodeLinkedBackup(plans,digest,MAX_SYNTHETIC_RECORD_PARTS_BYTES);
  assert.ok(encoded.bytes.length>8*1024*1024);
  const options={...encoded,sql:()=>{throw Error('unexpected database access');},runId:'synthetic-linked-test0001'};
  assert.equal((await restoreSyntheticCatalogBackup(options)).code,'INVALID_LINKED_BACKUP_INPUT');
  assert.equal((await restoreSyntheticCatalogBackup({...options,maxBytes:MAX_SYNTHETIC_RECORD_PARTS_BYTES})).code,
    'INVALID_SYNTHETIC_LINKED_PLAN');
  assert.equal((await restoreSyntheticCatalogBackup({...options,maxBytes:999999999})).code,'INVALID_LINKED_BACKUP_INPUT');
  // The lower-level restore must accept the same explicitly bounded format
  // as its matching backup API, then reject the deliberately invalid plans.
  assert.equal((await restoreSyntheticLinkedBackup(options)).code,'INVALID_LINKED_BACKUP_INPUT');
  assert.equal((await restoreSyntheticLinkedBackup({...options,maxBytes:MAX_SYNTHETIC_RECORD_PARTS_BYTES})).code,
    'INVALID_SYNTHETIC_LINKED_PLAN');
  assert.equal((await restoreSyntheticLinkedBackup({...options,maxBytes:999999999})).code,'INVALID_LINKED_BACKUP_INPUT');
});
