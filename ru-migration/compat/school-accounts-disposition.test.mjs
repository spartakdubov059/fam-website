import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostgresSchoolAccountReader,reviewSchoolAccountDisposition} from './school-accounts-disposition.mjs';
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',reviewer='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const source_sha256='a'.repeat(64),receipt='b'.repeat(64);
function reader(rows=[{id,source_sha256}]){
  return createPostgresSchoolAccountReader({async connect(){return {async query(sql,args){
    return {rows:sql.includes('FROM public.school_accounts')&&args[0]===null?rows:[]};
  },release(){}};}});
}
const decision={source_id:id,source_sha256,reviewed_by:reviewer,disposition:'exclude',archive_receipt:null};
test('school accounts never confer roles and require exact reviewed disposition',async()=>{
  const config={snapshotReader:reader(),decisions:[decision]};
  assert.equal((await reviewSchoolAccountDisposition(config)).ok,true);
  assert.equal((await reviewSchoolAccountDisposition({...config,decisions:[]})).code,'SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  assert.equal((await reviewSchoolAccountDisposition({...config,decisions:[{...decision,disposition:'grant_role'}]})).ok,false);
  assert.equal((await reviewSchoolAccountDisposition({...config,decisions:[{...decision,source_sha256:receipt}]})).ok,false);
});
test('restricted archive requires independent proof of the exact source digest',async()=>{
  const config={snapshotReader:reader(),decisions:[{...decision,disposition:'restricted_archive',archive_receipt:receipt}]};
  assert.equal((await reviewSchoolAccountDisposition(config)).code,'SCHOOL_ACCOUNT_ARCHIVE_PROOF_REQUIRED');
  assert.equal((await reviewSchoolAccountDisposition({...config,verifyArchiveReceipt:async input=>
    input.sourceId===id&&input.sourceSha256===source_sha256&&input.receipt===receipt})).ok,true);
});
test('empty source is recorded without granting access',async()=>{
  const result=await reviewSchoolAccountDisposition({snapshotReader:reader([]),decisions:[]});
  assert.equal(result.ok,true);assert.deepEqual(result.receipts,[]);assert.equal(result.live_import_authorized,false);
});
