import { isSequentialRestoreEndpoint } from './synthetic-loopback-endpoint.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {createYdbListingsRepository} from '../app/backend/repositories/ydb-listings.mjs';

// Only the disposable restore database created by run-synthetic-isolated-linked.
if (process.env.FAM_RU_SYNTHETIC_LISTING_TEST !== '1') throw Error('Synthetic test marker required');
const endpoint=process.env.FAM_RU_SYNTHETIC_RESTORE_ENDPOINT || 'grpc://127.0.0.1:2237/local';
if(endpoint!=='grpc://127.0.0.1:2237/local'&&!isSequentialRestoreEndpoint(endpoint))
  throw Error('Disposable restore YDB required');
const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
try {
  await driver.ready();
  const sql=query(driver);
  const repo=createYdbListingsRepository(sql);
  const row={submission_id:randomUUID(),user_id:randomUUID(),school_id:'synthetic-listing-replay',
    title:'Тестовая книга',description:'Синтетическое объявление',category:'Учёба',price_text:'Бесплатно',
    is_event:false,event_date:null,event_time:null,event_type:null,max_seats:0,image_key:null,photo_status:'none',status:'pending'};
  const first=await repo.createListing(row);
  assert.equal(first.id,row.submission_id);
  const replay=await repo.createListing(row);
  assert.equal(replay.id,first.id);
  assert.equal(replay.replayed,true);
  assert.deepEqual(await repo.createListing({...row,title:'Другой заголовок'}),{ok:false,code:'submission_conflict'});
  assert.deepEqual(await repo.createListing({...row,user_id:randomUUID()}),{ok:false,code:'submission_conflict'});
  const [quotas]=await sql`SELECT submission_count FROM fam_submission_quotas
    WHERE user_id=${row.user_id} AND action='listing';`;
  assert.equal(quotas.reduce((n,r)=>n+Number(r.submission_count),0),1);
  console.log('YDB_LISTING_REPLAY_PASS: same ID, content and owner; quota consumed once');
  const [profiles]=await sql`SELECT user_id,school_id,role FROM fam_user_profiles WHERE active=true LIMIT 100;`;
  const [messageQuotas]=await sql`SELECT user_id,submission_count FROM fam_submission_quotas WHERE action='message' LIMIT 10000;`;
  const busySenders=new Set(messageQuotas.filter(q=>Number(q.submission_count)>5).map(q=>q.user_id));
  const admin=profiles.find(p=>p.role==='school_admin'
    && profiles.some(x=>x.school_id===p.school_id&&x.user_id!==p.user_id&&!busySenders.has(x.user_id)));
  assert.ok(admin,'synthetic school with administrator and an available sender required');
  const sender=profiles.find(p=>p.school_id===admin.school_id&&p.user_id!==admin.user_id&&!busySenders.has(p.user_id));
  const receiver=admin;
  const message={submission_id:randomUUID(),sender_id:sender.user_id,receiver_id:receiver.user_id,
    school_id:admin.school_id,listing_id:'',body:'Синтетическое сообщение для проверки'};
  const pending=await repo.createPendingMessage(message);
  assert.equal(pending.id,message.submission_id);
  assert.deepEqual(await repo.createPendingMessage(message),{id:pending.id,status:'pending'});
  assert.deepEqual(await repo.createMessage({...message,body:'Другой текст'}),{ok:false,code:'submission_conflict'});
  assert.equal(await repo.decidePendingMessage({messageId:pending.id,schoolId:admin.school_id,
    reviewerId:admin.user_id,decision:'approve'}),true);
  assert.deepEqual(await repo.createPendingMessage(message),{id:pending.id,status:'approved'});
  const rejected={...message,submission_id:randomUUID(),body:'Вторая тестовая проверка'};
  assert.equal((await repo.createPendingMessage(rejected)).id,rejected.submission_id);
  assert.equal(await repo.decidePendingMessage({messageId:rejected.submission_id,schoolId:admin.school_id,
    reviewerId:admin.user_id,decision:'reject'}),true);
  assert.deepEqual(await repo.createPendingMessage(rejected),{ok:false,code:'submission_conflict'});
  const [stored]=await sql`SELECT id FROM fam_messages WHERE id=${pending.id} LIMIT 2;`;
  assert.equal(stored.length,1);
  console.log('YDB_MESSAGE_REPLAY_PASS: pending, approved, conflicting and rejected submissions');
  const imageKey=`pending/${sender.user_id}/${randomUUID()}.webp`;
  await sql`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
    VALUES (${imageKey},${sender.user_id},CurrentUtcTimestamp(),'pending','',CurrentUtcTimestamp());`;
  const idea={submission_id:randomUUID(),user_id:sender.user_id,school_id:admin.school_id,
    text:'Синтетическая идея школьной библиотеки',image_keys:[imageKey],image_status:'pending',
    ai_status:'pending',ai_summary:'',ai_reason:'',admin_status:'new'};
  const created=await repo.createIdea(idea);
  assert.equal(created.id,idea.submission_id);
  assert.deepEqual(await repo.createIdea(idea),{id:created.id,replayed:true});
  assert.deepEqual(await repo.createIdea({...idea,text:'Другой текст'}),{ok:false,code:'submission_conflict'});
  assert.deepEqual(await repo.createIdea({...idea,user_id:admin.user_id}),{ok:false,code:'submission_conflict'});
  assert.deepEqual(await repo.createIdea({...idea,image_keys:[],image_status:'none'}),{ok:false,code:'submission_conflict'});
  const [linked]=await sql`SELECT status FROM fam_pending_media WHERE object_key=${imageKey} LIMIT 1;`;
  assert.equal(linked[0].status,'linked');
  const [ideaQuota]=await sql`SELECT submission_count FROM fam_submission_quotas
    WHERE user_id=${sender.user_id} AND action='idea';`;
  assert.equal(ideaQuota.reduce((n,r)=>n+Number(r.submission_count),0),1);
  console.log('YDB_IDEA_REPLAY_PASS: identity, content and quota preserved');
} finally { await driver.close(); }
