import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {archiveSyntheticSchoolAccounts} from './synthetic-school-account-archive.mjs';
import {createSyntheticRestrictedArchive} from './synthetic-restricted-archive.mjs';
import {createSyntheticSchoolAccountPayloadReader} from './school-accounts-disposition.mjs';
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',reviewer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const hash=x=>createHash('sha256').update(x).digest('hex');
test('synthetic school account archive binds reviewed source and verifies encrypted readback',async()=>{
  const payload=Buffer.from('["synthetic","school account"]'),source_sha256=hash(payload);
  const rows=[{id,source_sha256}],snapshot_digest=hash(JSON.stringify(['fam-ru-school-accounts-v1',rows]));
  const snapshotReader={async readSnapshot(){return {ok:true,rows,snapshot_digest};}};
  const objects=new Map(),store={async putIfAbsent(k,b){if(!objects.has(k))objects.set(k,b);},async get(k){return objects.get(k);}};
  const archive=createSyntheticRestrictedArchive({environment:'synthetic',store,key:randomBytes(32),
    authorizeReview:async x=>x.sourceId===id&&x.reviewedBy===reviewer});
  const options={environment:'synthetic',snapshotReader,archive,readPayload:async()=>Buffer.from(payload),
    decisions:[{source_id:id,source_sha256,reviewed_by:reviewer}]};
  const result=await archiveSyntheticSchoolAccounts(options);
  assert.equal(result.ok,true);assert.equal(result.live_import_authorized,false);
  const receipt=result.receipts[0].archive_receipt;
  assert.deepEqual((await archive.restore({sourceTable:'public.school_accounts',sourceId:id,sourceSha256:source_sha256,
    reviewedBy:reviewer,receipt})).bytes,payload);
  assert.equal((await archiveSyntheticSchoolAccounts({...options,readPayload:async()=>Buffer.from('changed')})).code,'SCHOOL_ACCOUNT_SOURCE_CHANGED');
  assert.equal((await archiveSyntheticSchoolAccounts({...options,decisions:[]})).ok,false);
  assert.equal((await archiveSyntheticSchoolAccounts({...options,environment:'production'})).ok,false);
  assert.throws(()=>createSyntheticSchoolAccountPayloadReader({}, {environment:'production'}));
});
