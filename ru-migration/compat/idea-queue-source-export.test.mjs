import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {legacyIdeaQueueDigest,reconcileLegacyIdeaQueue} from './idea-queue-reconciliation.mjs';
import {createPostgresIdeaQueueReader,exportLegacyIdeaQueue} from './idea-queue-source-export.mjs';

const user='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const idea='cccccccc-cccc-4ccc-8ccc-cccccccccccc',reviewer='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const path=user+'/idea_'+idea+'.jpg',time='2026-11-24T11:00:00.123456Z';
const row={id,idea_id:idea,user_id:user,school_id:'synthetic',image_path:path,status:'processing',attempts:2,
  next_attempt_at:time,locked_until:null,last_reason_code:null,last_reason:null,created_at:time,updated_at:time};
const ideas=[{id:idea,user_id:user,school_id:'synthetic',image_paths:[path]}];
const keyHash=createHash('sha256').update(path).digest('hex');
const mediaPlan={ok:true,idea_images:[{idea_id:idea,image_index:0,user_id:user,school_id:'synthetic',object_key:'private-target'}],
  image_integrity:[{idea_id:idea,image_index:0,object_key:'private-target',source_key_sha256:keyHash}]};
const decisions=[{queue_id:id,source_sha256:legacyIdeaQueueDigest(row),reviewed_by:reviewer,
  reviewed_at:'2026-11-25T00:00:00Z',decision:'requeue'}];
test('active queue reconciles to private media and requires exact reviewed content',()=>{
  assert.equal(reconcileLegacyIdeaQueue([row],{ideas,mediaPlan,decisions}).ok,true);
  assert.equal(reconcileLegacyIdeaQueue([{...row,attempts:3}],{ideas,mediaPlan,decisions}).code,'IDEA_QUEUE_REVIEW_REQUIRED');
  assert.equal(reconcileLegacyIdeaQueue([row],{ideas,mediaPlan:{...mediaPlan,image_integrity:[]},decisions}).code,
    'IDEA_QUEUE_MEDIA_RECONCILIATION_REQUIRED');
  assert.equal(reconcileLegacyIdeaQueue([row],{ideas:[{...ideas[0],user_id:reviewer}],mediaPlan,decisions}).code,
    'IDEA_QUEUE_RELATION_MISMATCH');
});
test('terminal decisions cannot restart a worker and timestamps retain microseconds',()=>{
  const terminal={...row,status:'approved'};
  const review={...decisions[0],source_sha256:legacyIdeaQueueDigest(terminal)};
  assert.equal(reconcileLegacyIdeaQueue([terminal],{ideas,mediaPlan,decisions:[review]}).code,'IDEA_QUEUE_DECISION_MISMATCH');
  assert.equal(reconcileLegacyIdeaQueue([terminal],{ideas,mediaPlan:{ok:true,idea_images:[],image_integrity:[]},
    decisions:[{...review,decision:'archive_terminal'}]}).ok,true);
  assert.equal(reconcileLegacyIdeaQueue([row],{ideas,mediaPlan,
    decisions:[{...decisions[0],reviewed_at:'2026-11-24T11:00:00.123455Z'}]}).code,'IDEA_QUEUE_REVIEW_REQUIRED');
});
test('bounded read-only source connects to reconciliation',async()=>{
  const calls=[];
  const pool={async connect(){return {async query(sql,args){calls.push(sql);
    return {rows:sql.includes('FROM private.idea_image_moderation_queue')&&args[0]===null?[row]:[]};
  },release(){}};}};
  const snapshotReader=createPostgresIdeaQueueReader(pool);
  const result=await exportLegacyIdeaQueue({snapshotReader,ideas,mediaPlan,decisions,pageSize:1,maxRows:1});
  assert.equal(result.ok,true);
  assert.equal(calls[0],'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(result.mapping.receipts[0].image_index,0);
});
