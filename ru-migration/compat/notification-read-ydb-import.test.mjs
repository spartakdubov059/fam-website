import test from 'node:test';
import assert from 'node:assert/strict';
import {createNotificationReadYdbImporter,toYdbTimestamp} from './notification-read-ydb-import.mjs';

const user='edededed-eded-4ded-8ded-edededed0101';
const stamp='2026-11-27T12:00:00.123456Z';
const plan=()=>({ok:true,code:'NOTIFICATION_READ_MAPPING_READY',live_import_authorized:false,
  rows:[{user_id:user,notification_key:'synthetic:notice:1',read_at:stamp}]});

test('rejects invalid read-marker plans before opening a YDB transaction',async()=>{
  let begins=0;
  const sql=()=>{throw new Error('unexpected query');};
  sql.begin=async()=>{begins++;throw new Error('unexpected transaction');};
  const importer=createNotificationReadYdbImporter(sql);
  for(const [mutate,code] of [
    [value=>{value.live_import_authorized=true;},'INVALID_NOTIFICATION_READ_IMPORT_PLAN'],
    [value=>{value.rows[0].read_at='2026-11-27T12:00:00.1234567Z';},'INVALID_NOTIFICATION_READ_IMPORT_ROW'],
    [value=>{value.rows[0].read_at='2026-02-30T12:00:00.123456Z';},'INVALID_NOTIFICATION_READ_IMPORT_ROW'],
    [value=>{value.rows[0].user_id='bad';},'INVALID_NOTIFICATION_READ_IMPORT_ROW'],
    [value=>{value.rows.push({...value.rows[0]});},'DUPLICATE_NOTIFICATION_READ_IMPORT_ROW'],
  ]){
    const invalid=plan();mutate(invalid);
    assert.equal((await importer.importBatch(invalid)).code,code);
  }
  assert.equal((await importer.importBatch({...plan(),rows:[]})).code,'EMPTY_NOTIFICATION_READ_IMPORT');
  assert.equal(begins,0);
});

test('normalizes offsets to UTC without losing PostgreSQL microseconds',()=>{
  assert.equal(toYdbTimestamp('2026-11-27T15:00:00.654321+03:00'),'2026-11-27T12:00:00.654321Z');
  assert.equal(toYdbTimestamp('2026-11-27T12:00:00.1Z'),'2026-11-27T12:00:00.100000Z');
  assert.equal(toYdbTimestamp('2026-11-27T12:00:00.123456Z'),'2026-11-27T12:00:00.123456Z');
});

test('preserves specific conflict codes through the YDB transaction cause wrapper',async()=>{
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    const tx=(strings)=>{
      const statement=strings.join('?');
      if(statement.includes('SELECT user_id FROM fam_user_profiles'))return Promise.resolve([[{user_id:user}]]);
      if(statement.includes('SELECT user_id FROM fam_notification_reads'))return Promise.resolve([[{user_id:user}]]);
      if(statement.includes('SELECT read_at = CAST'))return Promise.resolve([[{exact_timestamp:false}]]);
      throw new Error('unexpected synthetic YDB statement');
    };
    try{return await callback(tx);}catch(cause){throw new Error('Transaction failed.',{cause});}
  };
  const result=await createNotificationReadYdbImporter(sql).importBatch(plan());
  assert.equal(result.code,'NOTIFICATION_READ_TARGET_CONFLICT');
});

test('refuses orphan notification reads before writing',async()=>{
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>callback(strings=>{
    assert.match(strings.join('?'),/SELECT user_id FROM fam_user_profiles/);
    return Promise.resolve([[]]);
  });
  assert.equal((await createNotificationReadYdbImporter(sql).importBatch(plan())).code,
    'NOTIFICATION_READ_TARGET_USER_MISSING_OR_AMBIGUOUS');
});
