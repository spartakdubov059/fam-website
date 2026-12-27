import test from 'node:test';
import assert from 'node:assert/strict';
import { createMessageYdbImporter } from './message-ydb-import.mjs';

const sender='edededed-eded-4ded-8ded-edededed0101';
const receiver='edededed-eded-4ded-8ded-edededed0102';
const listing='edededed-eded-4ded-8ded-edededed0103';
const id='edededed-eded-4ded-8ded-edededed0104';
const school='synthetic-school';
const row=(overrides={})=>({id,sender_id:sender,receiver_id:receiver,school_id:school,listing_id:listing,
  body:'Synthetic reviewed message',is_read:false,created_at:'2026-11-20T10:00:00.123456Z',...overrides});
const plan=(rows=[row()])=>({ok:true,code:'MESSAGE_MAPPING_READY',rows,live_import_authorized:false});

function memorySql(){
  const profiles=new Map([[sender,school],[receiver,school]]);
  const listings=new Map([[listing,{user_id:receiver,school_id:school}]]);
  let messages=new Map(),begins=0;
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    begins++;
    const snapshot=new Map(messages);
    const tx=(strings,...values)=>{
      const statement=strings.join('?');
      if(statement.includes('SELECT school_id FROM fam_user_profiles')){
        const found=profiles.get(values[0]);return Promise.resolve([[...(found===undefined?[]:[{school_id:found}])]]);
      }
      if(statement.includes('SELECT user_id,school_id FROM fam_listings')){
        const found=listings.get(values[0]);return Promise.resolve([[...(found===undefined?[]:[found])]]);
      }
      if(statement.includes('SELECT id FROM fam_messages')){
        const found=messages.get(values[0]);return Promise.resolve([[...(found===undefined?[]:[{id:found.id}])]]);
      }
      if(statement.includes('AS exact_sender')){
        const found=messages.get(values.at(-1));
        if(!found)return Promise.resolve([[]]);
        return Promise.resolve([[{
          exact_sender:found.sender_id===null?values[0]===true:found.sender_id===values[1],
          exact_receiver:found.receiver_id===null?values[2]===true:found.receiver_id===values[3],
          exact_school:found.school_id===values[4],exact_listing:found.listing_id===values[5],
          exact_body:found.body===values[6],exact_read:found.is_read===values[7],exact_timestamp:found.created_at===values[8],
        }]]);
      }
      if(statement.includes('INSERT INTO fam_messages')){
        const [messageId,senderNull,senderId,receiverNull,receiverId,schoolId,listingId,body,isRead,createdAt]=values;
        messages.set(messageId,{id:messageId,sender_id:senderNull?null:senderId,receiver_id:receiverNull?null:receiverId,school_id:schoolId,
          listing_id:listingId,body,is_read:isRead,created_at:createdAt});
        return Promise.resolve([[]]);
      }
      throw new Error(`unexpected synthetic query: ${statement}`);
    };
    try{return await callback(tx);}catch(error){messages=snapshot;throw new Error('transaction failed',{cause:error});}
  };
  return {sql,listings,state:()=>({messages,begins})};
}

test('rejects unauthorized, malformed, duplicate and empty message plans before opening YDB transaction',async()=>{
  const db=memorySql(),importer=createMessageYdbImporter(db.sql);
  assert.equal((await importer.importBatch({...plan(),live_import_authorized:true})).code,'INVALID_MESSAGE_IMPORT_PLAN');
  assert.equal((await importer.importBatch(plan([row({listing_id:null})]))).code,'INVALID_MESSAGE_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([row(),row()]))).code,'DUPLICATE_MESSAGE_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([]))).code,'EMPTY_MESSAGE_IMPORT');
  assert.equal(db.state().begins,0);
});

test('imports exact links, read state and microsecond timestamps; exact replay is idempotent',async()=>{
  const db=memorySql(),importer=createMessageYdbImporter(db.sql);
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
  const stored=db.state().messages.get(id);
  assert.equal(stored.created_at,'2026-11-20T10:00:00.123456Z');
  assert.equal(stored.listing_id,listing);assert.equal(stored.is_read,false);
  const conflict=await importer.importBatch(plan([row({body:'Different synthetic text'})]));
  assert.equal(conflict.code,'MESSAGE_TARGET_CONFLICT');
  assert.equal(db.state().messages.get(id).body,'Synthetic reviewed message');
});

test('imports a reviewed one-sided message only after verifying the surviving participant',async()=>{
  const db=memorySql(),importer=createMessageYdbImporter(db.sql),legacy=plan([row({sender_id:null,listing_id:''})]);
  assert.deepEqual(await importer.importBatch(legacy),{ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted:1,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importer.importBatch(legacy),{ok:true,code:'MESSAGE_BATCH_IMPORTED',inserted:0,unchanged:1,live_import_authorized:false});
  assert.equal(db.state().messages.get(id).sender_id,null);assert.equal(db.state().messages.get(id).receiver_id,receiver);
  assert.equal(db.state().begins,2);
});

test('rolls back earlier rows in the batch when a later message conflicts',async()=>{
  const db=memorySql(),importer=createMessageYdbImporter(db.sql);
  await importer.importBatch(plan());
  const earlier=row({id:'edededed-eded-4ded-8ded-edededed0105',listing_id:'',body:'Synthetic earlier row',created_at:'2026-11-19T10:00:00Z'});
  const result=await importer.importBatch(plan([earlier,row({body:'Conflicting synthetic text'})]));
  assert.equal(result.code,'MESSAGE_TARGET_CONFLICT');
  assert.equal(db.state().messages.has(earlier.id),false);
  assert.equal(db.state().messages.get(id).body,'Synthetic reviewed message');
});

test('historical references require content-bound proof and an absent target listing',async()=>{
  const {legacyMessageReviewDigest}=await import('./message-migration.mjs');
  const source=row(); const proof={source_id:id,source_sha256:legacyMessageReviewDigest({
    id,sender_id:sender,receiver_id:receiver,listing_id:listing,body:source.body,is_read:source.is_read,created_at:source.created_at}),
    listing_id:listing,school_id:school,decision:'retain_historical_reference'};
  const db=memorySql(), importer=createMessageYdbImporter(db.sql);
  const withProof={...plan([source]),orphan_listing_references:[proof]};
  assert.equal((await importer.importBatch(withProof)).code,'MESSAGE_TARGET_LISTING_SCOPE_MISMATCH',
    'a present target listing cannot be treated as absent');
  assert.equal((await importer.importBatch({...withProof,orphan_listing_references:[{...proof,source_sha256:'a'.repeat(64)}]})).code,
    'INVALID_MESSAGE_ORPHAN_REFERENCES');
  db.listings.delete(listing);
  assert.equal((await importer.importBatch(withProof)).inserted,1);
  assert.equal((await importer.importBatch(withProof)).unchanged,1);
  assert.equal(db.state().messages.get(id).listing_id,listing,'historical ID is preserved without recreating a listing');

});
