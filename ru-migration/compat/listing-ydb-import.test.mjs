import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createListingYdbImporter,toYdbListingTimestamp} from './listing-ydb-import.mjs';
import {legacyEventRowDigest,mapLegacyEvents,toLegacyEventListingImportPlan} from './legacy-event-migration.mjs';

const user='edededed-eded-4ded-8ded-edededed0101';
const school='synthetic-school';
const listingId='edededed-eded-4ded-8ded-edededed0102';
const stamp='2026-12-02T10:00:00.123456Z';
const listing=()=>({id:listingId,user_id:user,school_id:school,title:'Синтетическое объявление',
  description:'Только синтетические данные.',category:'Учёба',price_text:'0',status:'active',city:null,
  created_at:stamp,is_event:false,event_date:'',event_time:'',event_type:'',max_seats:0,image_key:'',photo_status:'none'});
const plan=(listings=[listing()])=>({ok:true,code:'LISTING_MAPPING_READY',listings,live_import_authorized:false});

function fixture(){
  const profiles=new Map([[user,{user_id:user,school_id:school}]]),listings=new Map(),pending=new Map();let begins=0;
  const sql=()=>{throw new Error('unexpected query outside transaction');};
  sql.begin=async callback=>{
    begins++;const snapshot={listings:new Map([...listings].map(([key,value])=>[key,{...value}])),pending:new Map(pending)};
    const tx=(strings,...values)=>{
      const statement=strings.join('?');
      if(statement.includes('FROM fam_user_profiles')){
        const [id]=values;return Promise.resolve([[...(profiles.has(id)?[profiles.get(id)]:[])] ]);
      }
      if(statement.includes('SELECT id FROM fam_listings WHERE image_key')){
        const [key]=values;return Promise.resolve([[...listings.values()].filter(row=>row.image_key===key).map(({id})=>({id}))]);
      }
      if(statement.includes('SELECT id FROM fam_listings')){
        const [id]=values;return Promise.resolve([[...(listings.has(id)?[{id}]:[])] ]);
      }
      if(statement.includes('exact_user')){
        const row=listings.get(values.at(-1));
        return Promise.resolve([[...(row?[{exact_user:row.user_id===values[0],exact_school:row.school_id===values[1],
          exact_title:row.title===values[2],exact_description:row.description===values[3],exact_category:row.category===values[4],
          exact_price:row.price_text===values[5],exact_status:row.status===values[6],city_is_null:row.city===null,
          exact_event:row.is_event===values[7],exact_event_date:row.event_date===values[8],exact_event_time:row.event_time===values[9],
          exact_event_type:row.event_type===values[10],exact_seats:row.max_seats===values[11],
          exact_image:row.image_key===values[12],exact_photo:row.photo_status===values[13],
          exact_created:row.created_at===values[14]}]:[])] ]);
      }
      if(statement.includes('AS exact_city')){
        const row=listings.get(values.at(-1));return Promise.resolve([[...(row?[{exact_city:statement.includes('IS NULL')?row.city===null:row.city===values[0]}]:[])] ]);
      }
      if(statement.includes('INSERT INTO fam_listings')){
        const [id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at,cityIsNull,cityValue]=values;
        listings.set(id,{id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,
          max_seats,status,created_at,city:cityIsNull?null:cityValue,image_key,photo_status});return Promise.resolve([[]]);
      }
      if(statement.includes('SELECT user_id,status FROM fam_pending_media')){
        const [key]=values;return Promise.resolve([[...(pending.has(key)?[{...pending.get(key)}]:[])] ]);
      }
      if(statement.includes('SELECT idea_id FROM fam_idea_images')||statement.includes('SELECT id FROM fam_avatar_reviews'))return Promise.resolve([[]]);
      if(statement.includes('INSERT INTO fam_pending_media')){
        const [object_key,user_id,...rest]=values;
        const staging=statement.includes("CurrentUtcTimestamp(),'pending'");
        pending.set(object_key,{user_id,created_at:rest[0]??null,status:staging?'pending':'linked',claim_token:'',claim_until:null});
        return Promise.resolve([[]]);
      }
      if(statement.includes('UPDATE fam_pending_media SET status =')){
        const [key,owner]=values;const media=pending.get(key);
        pending.set(key,{...media,status:'linked',claim_token:''});assert.equal(owner,media.user_id);
        return Promise.resolve([[]]);
      }
      throw new Error('unexpected listing statement: '+statement);
    };
    try{return await callback(tx);}catch(cause){listings.clear();for(const [key,value] of snapshot.listings)listings.set(key,value);
      pending.clear();for(const [key,value] of snapshot.pending)pending.set(key,value);
      throw new Error('Transaction failed.',{cause});}
  };
  return {sql,profiles,listings,pending,get begins(){return begins;}};
}

const mediaPlan=()=>{
  const imageKey=`pending/${user}/edededed-eded-4ded-8ded-edededed0109.webp`;
  const row={...listing(),status:'hidden',image_key:imageKey,photo_status:'pending'};
  return {ok:true,code:'LISTING_MEDIA_MAPPING_READY',listings:[row],live_import_authorized:false,
    listing_media:[{listing_id:listingId,user_id:user,image_key:imageKey,source_sha256:'a'.repeat(64),
      target_sha256:'b'.repeat(64),byte_length:120,source_review_status:'approved',source_review_created_at:null}]};
};

test('rejects unsafe, malformed, or media-bearing listing import plans before transaction',async()=>{
  const f=fixture(),importer=createListingYdbImporter(f.sql);
  assert.equal((await importer.importBatch({...plan(),live_import_authorized:true})).code,'INVALID_LISTING_IMPORT_PLAN');
  assert.equal((await importer.importBatch(plan([{...listing(),image_key:'pending/'+user+'/'+listingId+'.webp',photo_status:'pending'}]))).code,'INVALID_LISTING_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([{...listing(),max_seats:-1}]))).code,'INVALID_LISTING_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([{...listing(),created_at:'2026-02-30T00:00:00Z'}]))).code,'INVALID_LISTING_IMPORT_ROW');
  assert.equal((await importer.importBatch(plan([{...listing(),is_event:true,category:'Мероприятия',event_type:'open',event_date:'2026-02-30'}]))).code,'INVALID_LISTING_IMPORT_ROW');
  assert.equal((await importer.importBatch({...mediaPlan(),listing_media:[{...mediaPlan().listing_media[0],target_sha256:'bad'}]})).code,'INVALID_LISTING_MEDIA_IMPORT_ROW');
  assert.equal((await importer.importBatch({...mediaPlan(),listings:[{...mediaPlan().listings[0],user_id:'edededed-eded-4ded-8ded-edededed0103'}]})).code,'LISTING_MEDIA_IMPORT_RELATION_MISMATCH');
  assert.equal((await importer.importBatch(plan([listing(),listing()]))).code,'DUPLICATE_LISTING_IMPORT_ID');
  assert.equal((await importer.importBatch(plan([]))).code,'EMPTY_LISTING_IMPORT');
  assert.equal(f.begins,0);
});

test('preserves microseconds and normalizes timestamp offsets',()=>{
  assert.equal(toYdbListingTimestamp(stamp),stamp);
  assert.equal(toYdbListingTimestamp('2026-12-02T13:00:00.654321+03:00'),'2026-12-02T10:00:00.654321Z');
});

test('imports media-free listings transactionally and exact retries are idempotent',async()=>{
  const f=fixture(),importer=createListingYdbImporter(f.sql);
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'LISTING_BATCH_IMPORTED',inserted:1,unchanged:0,media_linked:0,live_import_authorized:false});
  assert.equal(f.listings.get(listingId).title,'Синтетическое объявление');
  assert.deepEqual(await importer.importBatch(plan()),{ok:true,code:'LISTING_BATCH_IMPORTED',inserted:0,unchanged:1,media_linked:0,live_import_authorized:false});
});

test('imports a reviewed synthetic legacy event through the existing transaction writer preserving ID and fields',async()=>{
  const f=fixture(),importer=createListingYdbImporter(f.sql);
  const event={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',school_id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    organizer_id:user,title:'Synthetic historical event',description:'Synthetic event description',image_url:null,
    city:'Москва',participants_needed:12,status:'pending',event_date:'2026-12-10T12:15:00.123456+03:00',created_at:stamp};
  const targetUser='dddddddd-dddd-4ddd-8ddd-dddddddddddd',targetSchool='synthetic-school-ru';
  f.profiles.set(targetUser,{user_id:targetUser,school_id:targetSchool});
  const review={source_digest:legacyEventRowDigest(event),target_school_id:targetSchool,target_user_id:targetUser,
    event_type:'limited',max_seats:12,participants_needed_resolution:'confirmed_max_seats',
    source_status_resolution:'pending_candidate_import_hidden',target_price_text:'',target_status:'hidden',event_date:'2026-12-10',event_time:'12:15',
    image_disposition:'no_image_confirmed',duplicate_listing_id:null,reviewed_by:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'};
  const mapped=mapLegacyEvents([event],[review],{existingListingIds:new Set()});
  assert.equal(mapped.ok,true,JSON.stringify(mapped));
  const plan=toLegacyEventListingImportPlan(mapped);
  assert.equal(plan.ok,true,JSON.stringify(plan));
  assert.deepEqual(await importer.importBatch(plan),{ok:true,code:'LISTING_BATCH_IMPORTED',inserted:1,unchanged:0,media_linked:0,live_import_authorized:false});
  const restored=f.listings.get(event.id);
  assert.equal(restored.id,event.id);
  assert.equal(restored.user_id,targetUser);
  assert.equal(restored.school_id,targetSchool);
  assert.equal(restored.status,'hidden');
  assert.equal(restored.is_event,true);
  assert.equal(restored.city,event.city);
  assert.equal(restored.max_seats,event.participants_needed);
  assert.equal(restored.event_date,'2026-12-10');
  assert.deepEqual(await importer.importBatch(plan),{ok:true,code:'LISTING_BATCH_IMPORTED',inserted:0,unchanged:1,media_linked:0,live_import_authorized:false});
});

test('links reconciled private photos in the same transaction and exact retry preserves moderation state',async()=>{
  const f=fixture(),importer=createListingYdbImporter(f.sql),mapped=mediaPlan();
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'LISTING_BATCH_IMPORTED',inserted:1,unchanged:0,
    media_linked:1,live_import_authorized:false});
  assert.equal(f.listings.get(listingId).status,'hidden');
  assert.equal(f.listings.get(listingId).photo_status,'pending');
  assert.equal(f.pending.get(mapped.listing_media[0].image_key).status,'linked');
  assert.deepEqual(await importer.importBatch(mapped),{ok:true,code:'LISTING_BATCH_IMPORTED',inserted:0,unchanged:1,
    media_linked:1,live_import_authorized:false});
});

test('rejects owner-school mismatches and conflicting replay state',async()=>{
  const f=fixture(),importer=createListingYdbImporter(f.sql);
  assert.equal((await importer.importBatch(plan([{...listing(),school_id:'other-school'}]))).code,'LISTING_TARGET_SCHOOL_MISMATCH');
  await importer.importBatch(plan());f.listings.get(listingId).title='changed';
  assert.equal((await importer.importBatch(plan())).code,'LISTING_TARGET_CONFLICT');
});

test('rolls back earlier rows when a later listing conflicts',async()=>{
  const f=fixture(),other='edededed-eded-4ded-8ded-edededed0103';
  f.profiles.set(other,{user_id:other,school_id:school});
  const conflicting={...listing(),user_id:other};
  f.listings.set(listingId,{...conflicting,title:'already different'});
  const first={...listing(),id:'edededed-eded-4ded-8ded-edededed0104'};
  const result=await createListingYdbImporter(f.sql).importBatch(plan([first,conflicting]));
  assert.equal(result.code,'LISTING_TARGET_CONFLICT');
  assert.equal(f.listings.has(first.id),false);
});

test('the isolated YDB workflow applies the nullable city migration before real-schema listing rehearsal',()=>{
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(workflow.includes('39_listing_city_source_parity.yql'));
  assert.ok(workflow.includes('integration-synthetic-listing-media-import.mjs'));
  assert.ok(workflow.includes('integration-synthetic-legacy-event-import.mjs'));
  const integration=readFileSync(new URL('./integration-synthetic-listing-media-import.mjs',import.meta.url),'utf8');
  assert.ok(integration.includes('createListingYdbImporter'));
  assert.ok(integration.includes('later conflict rolls back an earlier media-free listing insert'));
  assert.equal(JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8')).scripts.test,'node --test *.test.mjs');
});
