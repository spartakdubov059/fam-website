import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {prepareLinkedIdeaQueue,createLinkedIdeaQueueVerifier} from './linked-idea-queue.mjs';

const user='11111111-1111-4111-8111-111111111111',idea='22222222-2222-4222-8222-222222222222';
const image='33333333-3333-4333-8333-333333333333',source='44444444-4444-4444-8444-444444444444';
const reviewer='55555555-5555-4555-8555-555555555555';
const stamp='2026-11-29T13:14:15.123456Z',key='pending/'+user+'/'+image+'.webp',digest='a'.repeat(64);
function fixture(){
  const picture={idea_id:idea,image_index:0,object_key:key,user_id:user,school_id:'school',created_at:stamp};
  const media={ok:true,code:'IDEA_IMAGE_MAPPING_READY',live_import_authorized:false,idea_images:[picture],
    pending_media:[{object_key:key,user_id:user,created_at:stamp,status:'linked',claim_token:'',claim_until:stamp}],
    idea_review_states:[{idea_id:idea,image_status:'pending',ai_status:'pending'}],
    image_integrity:[{idea_id:idea,image_index:0,object_key:key,source_key_sha256:digest,
      source_sha256:digest,target_sha256:digest,byte_length:10}]};
  const ideas={content:{ideas:[{id:idea,user_id:user,school_id:'school'}],
    image_manifest:[{idea_id:idea,user_id:user,school_id:'school',source_key_sha256s:[digest]}]},media};
  const queue={code:'IDEA_QUEUE_LINKED_PLAN',source_digest:digest,
    rows:[{source_id:source,source_sha256:digest,idea_id:idea,image_index:0,decision:'requeue',
      reviewed_by:reviewer,reviewed_at:stamp}]};
  return {ideas,queue,picture};
}
test('linked queue requires a unique receipt and its original image',()=>{
  const {ideas,queue}=fixture();
  assert.equal(prepareLinkedIdeaQueue(queue,ideas).ok,true);
  assert.equal(prepareLinkedIdeaQueue({...queue,rows:[...queue.rows,...queue.rows]},ideas).ok,false);
  assert.equal(prepareLinkedIdeaQueue({...queue,rows:[{...queue.rows[0],image_index:1}]},ideas).ok,false);
  assert.equal(prepareLinkedIdeaQueue({...queue,rows:[{...queue.rows[0],decision:'archive_terminal'}]},ideas).ok,true);
});
test('requeued images must still be linked and awaiting review',async()=>{
  const {ideas,queue,picture}=fixture();
  let status='pending',links=[picture],role='school_admin',suspended=false;
  const sql=async strings=>[strings[0].includes('fam_user_profiles')?[{school_id:'school',role,active:true}]
    :strings[0].includes('fam_account_suspensions')?(suspended?[{}]:[])
    :strings[0].includes('fam_idea_images')?links:[{image_status:status,ai_status:'pending'}]];
  const verifier=createLinkedIdeaQueueVerifier(sql,ideas);
  assert.deepEqual(await verifier.importBatch(queue),{ok:true,inserted:0,unchanged:1});
  links=[];assert.equal((await verifier.importBatch(queue)).ok,false);
  links=[picture];status='approved';assert.equal((await verifier.importBatch(queue)).ok,false);
  status='pending';role='student';assert.equal((await verifier.importBatch(queue)).code,'LINKED_IDEA_QUEUE_REVIEWER_UNAUTHORIZED');
  role='school_admin';suspended=true;assert.equal((await verifier.importBatch(queue)).code,'LINKED_IDEA_QUEUE_REVIEWER_SUSPENDED');
  assert.equal(prepareLinkedIdeaQueue({...queue,rows:[{...queue.rows[0],reviewed_by:user}]},ideas).code,
    'LINKED_IDEA_QUEUE_SELF_REVIEW');
});


test('large reviewed queue validates all receipts without losing ownership checks',()=>{
  const {ideas,queue}=fixture();
  const expanded={...ideas,content:{ideas:[],image_manifest:[]}};
  const rows=[];
  for(let i=0;i<501;i++){
    const id=randomUUID();
    expanded.content.ideas.push({id,user_id:user,school_id:'school'});
    expanded.content.image_manifest.push({idea_id:id,user_id:user,school_id:'school',source_key_sha256s:[digest]});
    rows.push({...queue.rows[0],source_id:randomUUID(),idea_id:id,decision:'archive_terminal'});
  }
  assert.equal(prepareLinkedIdeaQueue({...queue,rows},expanded).count,501);
  rows[500]={...rows[500],reviewed_by:user};
  assert.equal(prepareLinkedIdeaQueue({...queue,rows},expanded).code,'LINKED_IDEA_QUEUE_SELF_REVIEW');
});
