import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSubmissionQuotaYdbImporter,toYdbSubmissionQuotaTimestamp} from './submission-quota-ydb-import.mjs';

const user='edededed-eded-4ded-8ded-edededed0401';
const stamp='2026-12-02T10:00:00.123456Z';
const row=(user_id=user,action='listing',window_start=stamp,submission_count=6)=>({user_id,action,window_start,submission_count});
const plan=(rows=[row()],expired_rows_omitted=0)=>({ok:true,code:'SUBMISSION_QUOTA_MAPPING_READY',rows,
  expired_rows_omitted,live_import_authorized:false});

function fixture(){
  const profiles=new Set([user]),quotas=new Map();let begins=0;
  const key=(id,action,window)=>JSON.stringify([id,action,window]);
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    begins++;const snapshot=new Map([...quotas].map(([k,v])=>[k,{...v}]));
    const tx=(strings,...values)=>{
      const statement=strings.join('?');
      if(statement.includes('SELECT user_id FROM fam_user_profiles')){
        const [id]=values;return Promise.resolve([profiles.has(id)?[{user_id:id}]:[]]);
      }
      if(statement.includes('SELECT window_start,submission_count FROM fam_submission_quotas')){
        const [id,action]=values;return Promise.resolve([[...quotas.values()]
          .filter(item=>item.user_id===id&&item.action===action)
          .sort((a,b)=>a.window_start.localeCompare(b.window_start))
          .map(({window_start,submission_count})=>({window_start,submission_count}))]);
      }
      if(statement.includes('SELECT window_start = CAST')){
        const [targetTime,count,id,action,filterTime]=values;
        assert.equal(targetTime,filterTime);
        const item=quotas.get(key(id,action,filterTime));
        return Promise.resolve([[...(item?[{exact_window:item.window_start===targetTime,
          exact_count:item.submission_count===count}]:[])]]);
      }
      if(statement.includes('INSERT INTO fam_submission_quotas')){
        const [id,action,window_start,submission_count]=values;
        quotas.set(key(id,action,window_start),{user_id:id,action,window_start,submission_count});
        return Promise.resolve([[]]);
      }
      throw new Error('unexpected synthetic quota statement: '+statement);
    };
    try{return await callback(tx);}catch(cause){quotas.clear();for(const [k,v] of snapshot)quotas.set(k,v);
      throw new Error('Transaction failed.',{cause});}
  };
  return {sql,profiles,quotas,begins};
}

test('rejects unauthorized and malformed quota plans before opening a transaction',async()=>{
  const f=fixture(),importer=createSubmissionQuotaYdbImporter(f.sql);
  assert.equal((await importer.importBatch({...plan(),live_import_authorized:true})).code,'INVALID_SUBMISSION_QUOTA_IMPORT_PLAN');
  assert.equal((await importer.importBatch({...plan(),expired_rows_omitted:-1})).code,'INVALID_SUBMISSION_QUOTA_IMPORT_PLAN');
  assert.equal((await importer.importBatch(plan([row(user,'listing','2026-02-30T00:00:00Z')]))).code,'INVALID_SUBMISSION_QUOTA_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([row(user,'unknown')]))).code,'INVALID_SUBMISSION_QUOTA_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([row(),row()]))).code,'DUPLICATE_SUBMISSION_QUOTA_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([]))).code,'EMPTY_SUBMISSION_QUOTA_IMPORT');
  assert.equal(f.begins,0);
});

test('preserves PostgreSQL microseconds and normalizes timezone offsets',()=>{
  assert.equal(toYdbSubmissionQuotaTimestamp(stamp),stamp);
  assert.equal(toYdbSubmissionQuotaTimestamp('2026-12-02T13:00:00.654321+03:00'),'2026-12-02T10:00:00.654321Z');
  assert.equal(toYdbSubmissionQuotaTimestamp('2026-12-02T10:00:00.1Z'),'2026-12-02T10:00:00.100000Z');
});

test('imports exhausted active counts without clipping, exact replay is idempotent',async()=>{
  const f=fixture(),importer=createSubmissionQuotaYdbImporter(f.sql);
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'SUBMISSION_QUOTA_BATCH_IMPORTED',
    inserted:1,unchanged:0,expired_rows_omitted:0,live_import_authorized:false});
  assert.deepEqual(f.quotas.get(JSON.stringify([user,'listing',stamp])),row());
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'SUBMISSION_QUOTA_BATCH_IMPORTED',
    inserted:0,unchanged:1,expired_rows_omitted:0,live_import_authorized:false});
});

test('expired source windows are reported without creating target rows',async()=>{
  const f=fixture(),result=await createSubmissionQuotaYdbImporter(f.sql).importBatch(plan([],2));
  assert.deepEqual(result,{ok:true,code:'SUBMISSION_QUOTA_NO_ACTIVE_ROWS',inserted:0,unchanged:0,
    expired_rows_omitted:2,live_import_authorized:false});
  assert.equal(f.begins,0);
});

test('conflicting target row rolls back prior writes in the same batch',async()=>{
  const f=fixture(),secondUser='edededed-eded-4ded-8ded-edededed0402',thirdUser='edededed-eded-4ded-8ded-edededed0403';
  f.profiles.add(secondUser);f.profiles.add(thirdUser);
  const thirdRow=row(thirdUser,'listing','2026-12-02T10:00:00.123456Z',2);
  f.quotas.set(JSON.stringify([thirdUser,'listing',stamp]),{...thirdRow,submission_count:4});
  const result=await createSubmissionQuotaYdbImporter(f.sql).importBatch(plan([
    row(secondUser,'listing',stamp,5),thirdRow,
  ]));
  assert.equal(result.code,'SUBMISSION_QUOTA_TARGET_CONFLICT');
  assert.equal(f.quotas.has(JSON.stringify([secondUser,'listing',stamp])),false,'first quota row was rolled back');
  assert.equal(f.quotas.get(JSON.stringify([thirdUser,'listing',stamp])).submission_count,4);
});

test('missing user and a different existing quota window fail closed',async()=>{
  const f=fixture(),importer=createSubmissionQuotaYdbImporter(f.sql);
  const missing='edededed-eded-4ded-8ded-edededed0499';
  assert.equal((await importer.importBatch(plan([row(missing)]))).code,'SUBMISSION_QUOTA_TARGET_USER_MISSING_OR_AMBIGUOUS');
  f.quotas.set(JSON.stringify([user,'listing','2026-12-02T09:00:00.000000Z']),
    row(user,'listing','2026-12-02T09:00:00.000000Z',1));
  assert.equal((await importer.importBatch(plan())).code,'SUBMISSION_QUOTA_TARGET_CONFLICT');
});

test('pinned CI runs quota writer tests and the YDB rehearsal after schema creation',()=>{
  const sdk=readFileSync(new URL('../../.github/workflows/fam-ru-sdk-compat.yml',import.meta.url),'utf8');
  const ydb=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  const compatPackage=JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8'));
  assert.equal(compatPackage.scripts.test,'node --test *.test.mjs');
  assert.match(sdk,/npm test --prefix ru-migration\/compat/);
  assert.ok(ydb.indexOf('28_submission_quotas.yql')<ydb.indexOf('integration-synthetic-submission-quota-import.mjs'));
});

test('quota imports resume after a failed chunk and reject cross-chunk duplicates before writes',async()=>{
  const f=fixture(),originalBegin=f.sql.begin;let attempts=0;
  f.sql.begin=async callback=>{
    if(++attempts===2)throw Error('synthetic interruption');
    return originalBegin(callback);
  };
  const users=Array.from({length:501},(_,i)=>`00000000-0000-4000-8000-${(i+1).toString(16).padStart(12,'0')}`);
  for(const id of users)f.profiles.add(id);
  const input=plan(users.map(id=>row(id)));
  const importer=createSubmissionQuotaYdbImporter(f.sql);
  const first=await importer.importBatch(input);
  assert.equal(first.ok,false);assert.equal(first.completed_rows,250);assert.equal(f.quotas.size,250);
  const replay=await importer.importBatch(input);
  assert.equal(replay.ok,true);assert.equal(replay.unchanged,250);assert.equal(replay.inserted,251);
  const before=attempts;
  assert.equal((await importer.importBatch(plan([...input.rows,input.rows[0]]))).code,'DUPLICATE_SUBMISSION_QUOTA_IMPORT_ROW');
  assert.equal(attempts,before);
});
