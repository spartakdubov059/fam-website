import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdeaImageYdbImporter} from './idea-image-ydb-import.mjs';

const idea='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const user='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const object=`pending/${user}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp`;
const timestamp='2026-11-27T08:59:58.123456Z';
const plan=()=>({ok:true,code:'IDEA_IMAGE_MAPPING_READY',live_import_authorized:false,
  idea_images:[{idea_id:idea,image_index:0,object_key:object,user_id:user,school_id:'lyceum_3',created_at:timestamp}],
  pending_media:[{object_key:object,user_id:user,created_at:timestamp,status:'linked',claim_token:'',claim_until:timestamp}],
  idea_review_states:[{idea_id:idea,image_status:'pending',ai_status:'pending'}],
  image_integrity:[{idea_id:idea,image_index:0,object_key:object,source_key_sha256:'c'.repeat(64),source_sha256:'a'.repeat(64),target_sha256:'b'.repeat(64),byte_length:64}]});

test('rejects malformed or inconsistent image plans before opening a YDB transaction',async()=>{
  let begins=0;
  const sql=()=>{throw new Error('unexpected query');};
  sql.begin=async()=>{begins++;throw new Error('unexpected transaction');};
  const importer=createIdeaImageYdbImporter(sql);
  for(const [mutate,code] of [
    [value=>{value.live_import_authorized=true;},'INVALID_IDEA_IMAGE_IMPORT_PLAN'],
    [value=>{value.idea_images[0].school_id='';},'INVALID_IDEA_IMAGE_TARGET_PLAN'],
    [value=>{value.pending_media[0].user_id=idea;},'INVALID_IDEA_IMAGE_MEDIA_PLAN'],
    [value=>{value.image_integrity[0].target_sha256='invalid';},'INVALID_IDEA_IMAGE_INTEGRITY_PLAN'],
    [value=>{value.idea_review_states[0].image_status='approved';},'IDEA_IMAGE_REVIEW_STATE_MISMATCH'],
  ]){
    const invalid=plan();mutate(invalid);
    assert.equal((await importer.importBatch(invalid)).code,code);
  }
  assert.equal((await importer.importBatch({...plan(),idea_images:[],pending_media:[],idea_review_states:[],image_integrity:[]})).code,'EMPTY_IDEA_IMAGE_IMPORT');
  assert.equal(begins,0);
});

test('preserves a specific conflict through the YDB transaction cause wrapper',async()=>{
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    const tx=(strings)=>{
      const statement=strings.join('?');
      if(statement.includes('SELECT user_id,school_id,image_status,ai_status FROM fam_ideas'))
        return Promise.resolve([[{user_id:user,school_id:'lyceum_3',image_status:'none',ai_status:'approved'}]]);
      if(statement.includes('SELECT image_index,object_key,user_id,school_id FROM fam_idea_images'))return Promise.resolve([[]]);
      if(statement.includes('SELECT user_id,status FROM fam_pending_media'))return Promise.resolve([[{user_id:user,status:'linked'}]]);
      throw new Error('unexpected synthetic YDB statement');
    };
    try{return await callback(tx);}catch(cause){throw new Error('Transaction failed.',{cause});}
  };
  const result=await createIdeaImageYdbImporter(sql).importBatch(plan());
  assert.equal(result.code,'IDEA_IMAGE_TARGET_MEDIA_CONFLICT');
});
