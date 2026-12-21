import test from 'node:test';
import assert from 'node:assert/strict';
import {createSyntheticRecoveryLinker} from './synthetic-linked-accounts.mjs';

test('recovery requires an independent subject and explicit privileged-role approval',async()=>{
  let touched=false;
  const sql=()=>{touched=true;throw Error('unexpected database access');};
  const user='11111111-1111-4111-8111-111111111111',subject='90000000000000000001';
  const options={sql,pool:{},exported:{},school:'synthetic-school',subjects:{[user]:subject}};
  const row={user_id:user,subject,issuer:'https://login.yandex.ru',school_id:'synthetic-school',role:'student',active:true};
  const link=createSyntheticRecoveryLinker(options);
  await assert.rejects(link([{...row,subject:'90000000000000000002'}]),/authority mismatch/);
  await assert.rejects(link([{...row,role:'school_admin'}]),/authority mismatch/);
  await assert.rejects(link([{...row,active:false}]),/authority mismatch/);
  await assert.rejects(link([row,row]),/authority mismatch/);
  assert.equal(touched,false);
});
