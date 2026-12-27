import {createIdeaYdbImporter} from './idea-ydb-import.mjs';
import {mapLegacyIdeas} from './idea-migration.mjs';
import {mapLegacyIdeaImages} from './idea-image-migration.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { importLinkedRowBatches, importLinkedListingBatches, importLinkedIdeaBatches, supportsLinkedRowBatches } from './linked-row-batches.mjs';

const favoritePlan = count => ({
  ok: true, code: 'FAVORITE_MAPPING_READY', live_import_authorized: false,
  rows: Array.from({ length: count }, () => ({
    user_id: randomUUID(), listing_id: randomUUID(), legacy_source_id: randomUUID(), created_at: null,
  })),
});

test('large favorite plans resume after a failed chunk without duplicate inserts', async () => {
  const plan = favoritePlan(501), stored = new Set();
  let calls = 0, interrupt = true;
  const importer = { async importBatch(chunk) {
    calls++;
    if (interrupt && calls === 2) throw Error('interrupted');
    let inserted = 0, unchanged = 0;
    for (const row of chunk.rows) {
      if (stored.has(row.legacy_source_id)) unchanged++;
      else { stored.add(row.legacy_source_id); inserted++; }
    }
    return { ok: true, inserted, unchanged };
  } };
  assert.equal((await importLinkedRowBatches('favorites', importer, plan)).code, 'LINKED_ROW_BATCH_UNAVAILABLE');
  assert.equal(stored.size, 250);
  interrupt = false;
  const resumed = await importLinkedRowBatches('favorites', importer, plan);
  assert.deepEqual([resumed.inserted, resumed.unchanged, stored.size], [251, 250, 501]);
  const replay = await importLinkedRowBatches('favorites', importer, plan);
  assert.deepEqual([replay.inserted, replay.unchanged], [0, 501]);
});

test('cross-chunk duplicates and invalid rows are rejected before any write', async () => {
  const plan = favoritePlan(501);
  plan.rows[500].legacy_source_id = plan.rows[0].legacy_source_id;
  let calls = 0;
  const importer = { async importBatch() { calls++; } };
  assert.equal((await importLinkedRowBatches('favorites', importer, plan)).code, 'DUPLICATE_FAVORITE_IMPORT_ROW');
  assert.equal(calls, 0);
  assert.equal(supportsLinkedRowBatches('listings'), false);
  assert.equal((await importLinkedRowBatches('listings', importer, plan)).code, 'INVALID_LINKED_ROW_BATCHES');
});

test('message and notification plans preserve their domain validation and reject incomplete counts', async () => {
  const user = randomUUID(), peer = randomUUID(), id = randomUUID(), time = '2026-01-01T00:00:00Z';
  const messages = { ok: true, code: 'MESSAGE_MAPPING_READY', live_import_authorized: false,
    rows: [{ id, sender_id: user, receiver_id: peer, school_id: 'school', listing_id: '', body: 'Тест', is_read: false, created_at: time }] };
  const notices = { ok: true, code: 'NOTIFICATION_READ_MAPPING_READY', live_import_authorized: false,
    rows: [{ user_id: user, notification_key: 'synthetic:key', read_at: time }] };
  for (const [name, plan] of [['messages', messages], ['notification_reads', notices]]) {
    const result = await importLinkedRowBatches(name, { async importBatch() {
      return { ok: true, inserted: 0, unchanged: 0 };
    } }, plan);
    assert.equal(result.code, 'LINKED_ROW_BATCH_COUNT_MISMATCH');
  }
});

test('reviewed feedback, safety and administrative history validate across chunks', async () => {
  const user = randomUUID(), listing = randomUUID(), time = '2026-01-01T00:00:00Z';
  const cases = [
    ['feedback', 'FEEDBACK_MAPPING_READY', () => ({
      id: randomUUID(), event_id: listing, user_id: user, stars: 5, text: null, created_at: time,
    }), row => row.id],
    ['safety_incidents', 'SAFETY_INCIDENT_MAPPING_READY', i => ({
      school_id: 'synthetic', pair_fingerprint: 'a'.repeat(64), source_kind: 'message',
      category: 'unclear_safety_signal', incident_id: randomUUID(), severity: 'medium',
      created_at: time, reviewed_at: null, reviewed_by: null, actor_id: null, target_id: null,
      source_origin: null, evidence_excerpt: null,
    }), row => row.incident_id],
    ['school_admin_audit', 'SCHOOL_ADMIN_AUDIT_MAPPING_READY', () => ({
      event_id: randomUUID(), school_id: 'synthetic', actor_id: user, target_id: listing,
      action: 'role_granted', previous_role: 'student', assigned_role: 'council_member',
      request_id: randomUUID(), created_at: time,
    }), row => row.event_id],
  ];
  for (const [name, code, make, key] of cases) {
    const plan = { ok: true, code, live_import_authorized: false, rows: Array.from({ length: 501 }, make) };
    const stored = new Set();
    let calls = 0, interrupt = true;
    const importer = { async importBatch(chunk) {
      if (++calls === 2 && interrupt) throw Error('interrupted');
      let inserted = 0, unchanged = 0;
      for (const row of chunk.rows) {
        if (stored.has(key(row))) unchanged++;
        else { stored.add(key(row)); inserted++; }
      }
      return { ok: true, inserted, unchanged };
    } };
    assert.equal((await importLinkedRowBatches(name, importer, plan)).ok, false);
    assert.equal(stored.size, 250);
    interrupt = false;
    const resumed = await importLinkedRowBatches(name, importer, plan);
    assert.deepEqual([resumed.inserted, resumed.unchanged, stored.size], [251, 250, 501]);
    plan.rows[500] = plan.rows[0];
    const before = calls;
    assert.equal((await importLinkedRowBatches(name, importer, plan)).ok, false);
    assert.equal(calls, before);
  }
});

test('listing chunks keep private media attached and reject global conflicts before writing', async () => {
  const user = randomUUID();
  const listings = Array.from({ length: 501 }, () => ({
    id: randomUUID(), user_id: user, school_id: 'synthetic', title: 'Тест', description: 'Описание',
    category: 'Учёба', price_text: '0', status: 'active', city: null, created_at: '2026-01-01T00:00:00Z',
    is_event: false, event_date: '', event_time: '', event_type: '', max_seats: 0, image_key: '', photo_status: 'none',
  }));
  const imageKey = `pending/${user}/${randomUUID()}.webp`;
  Object.assign(listings[500], { image_key: imageKey, photo_status: 'pending', status: 'hidden' });
  const media = { listing_id: listings[500].id, user_id: user, image_key: imageKey,
    source_sha256: 'a'.repeat(64), target_sha256: 'b'.repeat(64), byte_length: 10,
    source_review_status: 'approved', source_review_created_at: null };
  const plan = { ok: true, code: 'LISTING_MEDIA_MAPPING_READY', live_import_authorized: false,
    listings, listing_media: [media] };
  const stored = new Set();
  let calls = 0, interrupt = true;
  const importer = { async importBatch(chunk) {
    if (++calls === 2 && interrupt) throw Error('interrupted');
    assert.ok(chunk.listing_media.every(item => chunk.listings.some(row => row.id === item.listing_id)));
    let inserted = 0, unchanged = 0;
    for (const row of chunk.listings) {
      if (stored.has(row.id)) unchanged++;
      else { stored.add(row.id); inserted++; }
    }
    return { ok: true, inserted, unchanged };
  } };
  assert.equal((await importLinkedListingBatches(importer, plan)).ok, false);
  assert.equal(stored.size, 100);
  interrupt = false;
  const resumed = await importLinkedListingBatches(importer, plan);
  assert.deepEqual([resumed.inserted, resumed.unchanged, stored.size], [401, 100, 501]);
  const replay = await importLinkedListingBatches(importer, plan);
  assert.deepEqual([replay.inserted, replay.unchanged], [0, 501]);
  const before = calls;
  assert.equal((await importLinkedListingBatches(importer, { ...plan, listings: [...listings, listings[0]] })).ok, false);
  assert.equal(calls, before);
});


test('501 ideas retain image links and review state across interruption and replay',async()=>{
  const user=randomUUID(),stamp='2026-01-01T00:00:00Z',bytes=Buffer.from('synthetic image');
  const source=Array.from({length:501},()=>{
    const id=randomUUID();
    return {id,user_id:user,school_id:'synthetic',text:'Синтетическая идея',ai_status:'approved',
      ai_summary:null,ai_reason:null,admin_status:'new',created_at:stamp,image_paths:[user+'/idea_'+id+'.png']};
  });
  const profiles=[{user_id:user,school_id:'synthetic'}],objects=new Map(),keys=new Map();
  const store={async put({idempotencyKey,sourceSha256}){
    if(!keys.has(idempotencyKey))keys.set(idempotencyKey,'pending/'+user+'/'+randomUUID()+'.webp');
    const key=keys.get(idempotencyKey),created=!objects.has(key);objects.set(key,bytes);
    return {key,created,contentType:'image/webp',bytes:bytes.length,sourceSha256,
      sha256:createHash('sha256').update(bytes).digest('hex')};
  },async get(key){return objects.get(key);},async delete(key){objects.delete(key);}};
  const content=mapLegacyIdeas(source,{profiles});
  const media=await mapLegacyIdeaImages(source.map(({id,user_id,school_id,created_at,image_paths})=>
    ({id,user_id,school_id,created_at,image_paths,ai_status:'pending'})),
    {profiles,mediaStore:store,readSourceObject:async()=>({bytes,contentType:'image/png'})});
  assert.equal(content.ok,true);assert.equal(media.ok,true);
  const stored=new Set();let calls=0,interrupt=true;
  const importer={async importBatch(chunk){
    if(++calls===2&&interrupt)throw Error('interrupted');
    assert.equal(chunk.media.idea_images.length,chunk.content.ideas.length);
    assert.equal(chunk.media.idea_review_states.length,chunk.content.ideas.length);
    let inserted=0,unchanged=0;
    for(const row of chunk.content.ideas){if(stored.has(row.id))unchanged++;else{stored.add(row.id);inserted++;}}
    return {ok:true,inserted,unchanged};
  }};
  const plan={content,media};
  assert.equal((await importLinkedIdeaBatches(importer,plan)).ok,false);
  assert.equal(stored.size,100);interrupt=false;
  const resumed=await importLinkedIdeaBatches(importer,plan);
  assert.deepEqual([resumed.inserted,resumed.unchanged,stored.size],[401,100,501]);
  const replay=await importLinkedIdeaBatches(importer,plan);
  assert.deepEqual([replay.inserted,replay.unchanged],[0,501]);
  const before=calls;
  assert.equal((await importLinkedIdeaBatches(importer,{...plan,content:{...content,ideas:[...content.ideas,content.ideas[0]]}})).ok,false);
  assert.equal(calls,before);
});


test('an empty but valid idea snapshot is a verified no-op',async()=>{
  const content=mapLegacyIdeas([],{profiles:[]});
  const media=await mapLegacyIdeaImages([],{profiles:[],readSourceObject:async()=>{},
    mediaStore:{put:async()=>{},get:async()=>{},delete:async()=>{}}});
  const sql=()=>{throw Error('no queries expected');};sql.begin=()=>{throw Error('no writes expected');};
  const result=await importLinkedIdeaBatches({async importBatch(chunk){
    return createIdeaYdbImporter(sql).importBatch(chunk.content,chunk.media);
  }},{content,media});
  assert.equal(result.code,'EMPTY_IDEA_IMPORT');
});

test('historical message reviews stay with their own chunks during interrupted replay',async()=>{
  const {mapLegacyMessages,legacyMessageReviewDigest}=await import('./message-migration.mjs');
  const {validateMessageImportPlan}=await import('./message-ydb-import.mjs');
  const sender=randomUUID(),receiver=randomUUID(),school='synthetic-school',listing=randomUUID();
  const messages=Array.from({length:5},()=>({id:randomUUID(),sender_id:sender,receiver_id:receiver,
    listing_id:listing,body:'Синтетическая история',is_read:true,created_at:'2026-01-01T00:00:00Z'}));
  const reviews=messages.map(row=>({source_id:row.id,source_sha256:legacyMessageReviewDigest(row),decision:'approved'}));
  const orphanListingReviews=reviews.map(row=>({...row,listing_id:listing,school_id:school,decision:'retain_historical_reference'}));
  const plan=mapLegacyMessages(messages,{profiles:[sender,receiver].map(user_id=>({user_id,school_id:school})),
    listings:[],reviewManifest:reviews,orphanListingReviews});
  assert.equal(plan.ok,true);
  let interrupted=true,calls=0;
  const stored=new Set();
  const importer={async importBatch(chunk){
    assert.equal(validateMessageImportPlan(chunk).ok,true);
    assert.deepEqual(new Set(chunk.orphan_listing_references.map(row=>row.source_id)),new Set(chunk.rows.map(row=>row.id)));
    if(++calls===2&&interrupted)throw Error('interrupted');
    let inserted=0,unchanged=0;
    for(const row of chunk.rows){if(stored.has(row.id))unchanged++;else{stored.add(row.id);inserted++;}}
    return {ok:true,inserted,unchanged};
  }};
  assert.equal((await importLinkedRowBatches('messages',importer,plan,2)).ok,false);
  assert.equal(stored.size,2);
  interrupted=false;
  const resumed=await importLinkedRowBatches('messages',importer,plan,2);
  assert.deepEqual([resumed.inserted,resumed.unchanged,stored.size],[3,2,5]);
});
