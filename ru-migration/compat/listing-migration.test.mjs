import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {importLinkedListingBatches} from './linked-row-batches.mjs';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import sharp from 'sharp';
import {createS3PendingImageStore} from '../app/backend/media/s3-pending-store.mjs';
import {mapLegacyListings,mapLegacyListingsWithMedia} from './listing-migration.mjs';

const user='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const owner='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const profiles=[{user_id:user,school_id:'lyceum_3'}];
const fixture=()=>({id:owner,user_id:user,title:'Учебник математики',category:'Учёба',description:'Синтетическое описание объявления.',
  price_text:'0',status:'active',created_at:'2026-11-27T08:59:58.123456Z',image_url:null,city:null,school_id:null,
  is_event:false,max_seats:0,event_date:null,event_time:null,event_type:null,moderation_status:'approved',photo_status:'none'});

test('maps an approved media-free listing, derives school from its verified owner and preserves time precision',()=>{
  const source=fixture(),result=mapLegacyListings([source],{profiles});
  assert.equal(result.ok,true);
  assert.equal(result.live_import_authorized,false);
  assert.deepEqual(result.listings[0],{id:source.id,user_id:user,school_id:'lyceum_3',title:source.title,
    description:source.description,category:source.category,price_text:source.price_text,status:source.status,
    city:null,created_at:source.created_at,is_event:false,event_date:'',event_time:'',event_type:'',max_seats:0,image_key:'',photo_status:'none'});
});

test('preserves bounded nullable source listing city exactly for school-scoped review',()=>{
  for(const city of [null,'','Саратов','  Казань  ']){
    const result=mapLegacyListings([{...fixture(),city}],{profiles});
    assert.equal(result.ok,true);
    assert.equal(result.listings[0].city,city);
  }
  for(const city of ['К'.repeat(121),`bad${String.fromCharCode(10)}city`,`bad${String.fromCharCode(0)}city`])
    assert.equal(mapLegacyListings([{...fixture(),city}],{profiles}).code,'INVALID_LISTING_ROW');
});

test('rejects control characters in nullable source listing city',()=>{
  for(const city of [`bad${String.fromCharCode(10)}city`,`bad${String.fromCharCode(0)}city`])
    assert.equal(mapLegacyListings([{...fixture(),city}],{profiles}).code,'INVALID_LISTING_ROW');
});

test('maps a bounded event without changing date, local time or owner school',()=>{
  const source={...fixture(),category:'Мероприятия',is_event:true,event_date:'2026-12-01',event_time:'09:30:00',event_type:'limited',max_seats:12};
  const result=mapLegacyListings([source],{profiles});
  assert.equal(result.ok,true);
  assert.equal(result.listings[0].event_date,'2026-12-01');
  assert.equal(result.listings[0].event_time,'09:30:00');
  assert.equal(result.listings[0].max_seats,12);
});

test('enforces source event capacity rules for limited, open and request types',()=>{
  const event={...fixture(),category:'Мероприятия',is_event:true,event_date:null,event_time:null,event_type:'limited',max_seats:1};
  assert.equal(mapLegacyListings([event],{profiles}).ok,true);
  for(const bad of [
    {...event,max_seats:0},
    {...event,event_type:'open'},
    {...event,event_type:'request',max_seats:1},
    {...event,max_seats:501},
  ])assert.equal(mapLegacyListings([bad],{profiles}).ok,false);
});

test('preserves valid source events with optional null date and time',()=>{
  const source={...fixture(),category:'Мероприятия',is_event:true,event_date:null,event_time:null,event_type:'open'};
  const result=mapLegacyListings([source],{profiles});
  assert.equal(result.ok,true);
  assert.equal(result.listings[0].event_date,'');
  assert.equal(result.listings[0].event_time,'');
  for(const partial of [
    {...source,event_date:'2026-12-01',event_time:null},
    {...source,event_date:null,event_time:'09:30:00'},
  ])assert.equal(mapLegacyListings([partial],{profiles}).ok,true);
});

test('maps a nullable source school only through an owner profile',()=>{
  assert.equal(mapLegacyListings([fixture()],{profiles}).listings[0].school_id,'lyceum_3');
  assert.equal(mapLegacyListings([{...fixture(),school_id:'gymnasium_4'}],{profiles}).code,'LISTING_SCHOOL_MISMATCH');
  assert.equal(mapLegacyListings([fixture()],{profiles:[]}).code,'LISTING_OWNER_MISMATCH');
});

test('non-event rows retain the actual source null event_type as the target empty value',()=>{
  const source=fixture();
  assert.equal(source.event_type,null);
  const result=mapLegacyListings([source],{profiles});
  assert.equal(result.ok,true);
  assert.equal(result.listings[0].event_type,'');
});

test('blocks source fields the RU schema cannot preserve',()=>{
  assert.equal(mapLegacyListings([{...fixture(),image_url:'https://legacy.invalid/photo'}],{profiles}).code,'LISTING_MEDIA_RECONCILIATION_REQUIRED');
  assert.equal(mapLegacyListings([{...fixture(),photo_status:'approved'}],{profiles}).code,'LISTING_MEDIA_RECONCILIATION_REQUIRED');
  assert.equal(mapLegacyListings([{...fixture(),moderation_status:'manual_review'}],{profiles}).code,'LISTING_CONTENT_REVIEW_REQUIRED');
});

test('listing image copy is owner scoped, digest verified, idempotent and held for fresh RU review',async()=>{
  const image=Buffer.from('synthetic image payload');
  const source={...fixture(),image_url:`https://storage.example/storage/v1/object/public/listings-images/listing_${user}_${owner}.png`,photo_status:'approved'};
  const target=new Map();let reads=0;
  // The fake store must return a target key satisfying UUID semantics.
  const validKey=`pending/${user}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const mediaStore={put:async({userId,bytes,sourceSha256})=>{
    assert.equal(userId,user);const created=!target.has(validKey);if(created)target.set(validKey,Buffer.from(bytes));
    return {key:validKey,contentType:'image/webp',bytes:image.length,sha256:createHash('sha256').update(image).digest('hex'),sourceSha256,created};
  }};
  mediaStore.get=async key=>Buffer.from(target.get(key));mediaStore.delete=async key=>target.delete(key);
  const transfer=()=>mapLegacyListingsWithMedia([source],{profiles,sourceOrigin:'https://storage.example',
    readSourceObject:async({bucket,key,userId:sourceUser})=>{reads++;assert.equal(bucket,'listings-images');assert.equal(key,`listing_${user}_${owner}.png`);assert.equal(sourceUser,user);return {bytes:image,contentType:'image/png'};},mediaStore});
  const first=await transfer();
  assert.equal(first.ok,true,JSON.stringify(first));assert.equal(first.live_import_authorized,false);
  assert.equal(first.listings[0].image_key,validKey);assert.equal(first.listings[0].photo_status,'pending');assert.equal(first.listings[0].status,'hidden');
  const second=await transfer();assert.equal(second.ok,true,JSON.stringify(second));assert.equal(reads,4);
  const legacyBucketRow={...source,image_url:`https://storage.example/storage/v1/object/public/listing-images/${user}/legacy/photo.png`};
  const oldBucket=await mapLegacyListingsWithMedia([legacyBucketRow],{profiles,sourceOrigin:'https://storage.example',
    readSourceObject:async({bucket,key})=>{assert.equal(bucket,'listing-images');assert.equal(key,`${user}/legacy/photo.png`);return {bytes:image,contentType:'image/png'};},mediaStore});
  assert.equal(oldBucket.ok,true,JSON.stringify(oldBucket));
  const noFetch=async()=>{throw Error('must reject before source access');};
  for(const image_url of [source.image_url.replace('https://storage.example','https://evil.example'),
    source.image_url.replace(`listing_${user}_`,'listing_22222222-2222-4222-8222-222222222222_'),
    source.image_url+'?redirect=https://evil.example']){
    const result=await mapLegacyListingsWithMedia([{...source,image_url}],{profiles,sourceOrigin:'https://storage.example',readSourceObject:noFetch,mediaStore});
    assert.equal(result.ok,false);
  }
});

test('a failed concurrent listing copy cannot delete another attempt’s verified image',async()=>{
  const image=Buffer.from('synthetic image payload');
  const source={...fixture(),image_url:`https://storage.example/storage/v1/object/public/listings-images/listing_${user}_${owner}.png`,photo_status:'approved'};
  const key=`pending/${user}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
  const objects=new Map();
  let firstRead,releaseFirst,reads=0;
  const reachedFirst=new Promise(resolve=>{firstRead=resolve;});
  const resumeFirst=new Promise(resolve=>{releaseFirst=resolve;});
  const mediaStore={
    async put({bytes,sourceSha256}){
      const created=!objects.has(key);
      if(created)objects.set(key,Buffer.from(bytes));
      return {key,contentType:'image/webp',bytes:bytes.length,
        sha256:createHash('sha256').update(bytes).digest('hex'),sourceSha256,created};
    },
    async get(objectKey){
      if(++reads===1){firstRead();await resumeFirst;return Buffer.from('corrupt response');}
      return Buffer.from(objects.get(objectKey));
    },
    async delete(objectKey){objects.delete(objectKey);},
  };
  const transfer=()=>mapLegacyListingsWithMedia([source],{profiles,sourceOrigin:'https://storage.example',
    readSourceObject:async()=>({bytes:image,contentType:'image/png'}),mediaStore});
  const first=transfer();
  await reachedFirst;
  let second;
  try{second=await transfer();}finally{releaseFirst();}
  assert.equal(second.ok,true);
  assert.equal((await first).code,'LISTING_MEDIA_TRANSFER_FAILED');
  assert.deepEqual(objects.get(key),image,'successful concurrent copy must remain available');
});

test('reconciles an unapproved private listing image queue into a fresh private RU review',async()=>{
  const image=Buffer.from('synthetic pending listing photo');
  const source={...fixture(),status:'hidden',photo_status:'pending'};
  const queue={listing_id:owner,user_id:user,image_path:`${user}/listing_${user}_request-2026.webp`,
    status:'processing',created_at:'2026-11-28T10:11:12.123456Z'};
  const target=new Map(),targetKey=`pending/${user}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.webp`;
  const mediaStore={
    put:async({userId,bytes,sourceSha256})=>{
      assert.equal(userId,user);assert.deepEqual(bytes,image);target.set(targetKey,Buffer.from(bytes));
      return {key:targetKey,contentType:'image/webp',bytes:image.length,
        sha256:createHash('sha256').update(image).digest('hex'),sourceSha256,created:true};
    },
    get:async key=>Buffer.from(target.get(key)),delete:async key=>target.delete(key),
  };
  const readSourceObject=async({bucket,key,userId:sourceUser})=>{
    assert.equal(bucket,'listing-images-pending');assert.equal(key,queue.image_path);assert.equal(sourceUser,user);
    return {bytes:image,contentType:'image/jpeg'};
  };
  const result=await mapLegacyListingsWithMedia([source],{profiles,sourceOrigin:'https://storage.example',
    imageReviewQueue:[queue],readSourceObject,mediaStore});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.listings[0].image_key,targetKey);
  assert.equal(result.listings[0].photo_status,'pending');
  assert.equal(result.listings[0].status,'hidden');
  assert.deepEqual(result.listing_media,[{listing_id:owner,user_id:user,image_key:targetKey,
    source_sha256:createHash('sha256').update(image).digest('hex'),
    target_sha256:createHash('sha256').update(image).digest('hex'),byte_length:image.length,
    source_review_status:'processing',source_review_created_at:queue.created_at}]);

  const noFetch=async()=>{throw Error('invalid queue state must fail before reading source bytes');};
  assert.equal((await mapLegacyListingsWithMedia([source],{profiles,sourceOrigin:'https://storage.example',
    readSourceObject:noFetch,mediaStore})).code,'LISTING_MEDIA_RECONCILIATION_REQUIRED');
  for(const invalidQueue of [
    {...queue,user_id:owner},
    {...queue,status:'queued'},
    {...queue,image_path:`${user}/../other.webp`},
    {...queue,listing_id:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'},
    {...queue,extra:'unreviewed operational field'},
  ])assert.notEqual((await mapLegacyListingsWithMedia([source],{profiles,sourceOrigin:'https://storage.example',
    imageReviewQueue:[invalidQueue],readSourceObject:noFetch,mediaStore})).ok,true);
});

test('pinned S3 client performs a private conditional listing-photo upload and verified retry on loopback',async()=>{
  const objects=new Map();let writes=0,preconditionHits=0,reads=0;
  const server=createServer(async(request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1');const [,bucket,...parts]=url.pathname.split('/');
    const key=parts.map(decodeURIComponent).join('/');
    if(bucket!=='fam-listing-loopback'||!request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')){
      response.writeHead(403);response.end();return;
    }
    if(request.method==='PUT'){
      const chunks=[];for await(const chunk of request)chunks.push(chunk);const bytes=Buffer.concat(chunks);writes++;
      assert.equal(request.headers['x-amz-server-side-encryption'],'AES256');
      assert.equal(request.headers['if-none-match'],'*');
      if(objects.has(key)){preconditionHits++;response.writeHead(412,{'content-type':'application/xml'});
        response.end('<Error><Code>PreconditionFailed</Code></Error>');return;}
      objects.set(key,{bytes,contentType:request.headers['content-type'],sourceSha256:request.headers['x-amz-meta-source_sha256'],
        outputSha256:request.headers['x-amz-meta-output_sha256']});
      response.writeHead(200,{etag:'"synthetic"'});response.end();return;
    }
    if(request.method==='GET'){
      const stored=objects.get(key);assert.ok(stored);reads++;
      response.writeHead(200,{'content-type':stored.contentType,'content-length':stored.bytes.length});
      response.end(stored.bytes);return;
    }
    if(request.method==='DELETE'){objects.delete(key);response.writeHead(204);response.end();return;}
    response.writeHead(400);response.end();
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let store;
  try{
    store=createS3PendingImageStore({FAM_RU_S3_ENDPOINT:`http://127.0.0.1:${server.address().port}`,
      FAM_RU_S3_BUCKET:'fam-listing-loopback',FAM_RU_S3_ACCESS_KEY_ID:'synthetic-key',
      FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-secret',FAM_RU_S3_REGION:'ru-central1'});
    const sourceBytes=await sharp({create:{width:12,height:8,channels:3,background:'#345678'}}).png().toBuffer();
    const source={...fixture(),image_url:`https://storage.example/storage/v1/object/public/listings-images/listing_${user}_${owner}.png`,photo_status:'approved'};
    const transfer=()=>mapLegacyListingsWithMedia([source],{profiles,sourceOrigin:'https://storage.example',
      readSourceObject:async()=>({bytes:sourceBytes,contentType:'image/png'}),mediaStore:store});
    const first=await transfer(),retry=await transfer();
    assert.equal(first.code,'LISTING_MEDIA_MAPPING_READY',JSON.stringify(first));
    assert.equal(retry.code,'LISTING_MEDIA_MAPPING_READY',JSON.stringify(retry));
    assert.equal(first.listings[0].image_key,retry.listings[0].image_key);
    assert.equal(first.listings[0].status,'hidden');assert.equal(first.listings[0].photo_status,'pending');
    assert.equal(writes,2);assert.equal(preconditionHits,1);assert.equal(reads,3);
    const normalized=objects.get(first.listings[0].image_key);assert.ok(normalized);
    assert.equal(normalized.contentType,'image/webp');
    assert.equal((await sharp(normalized.bytes).metadata()).format,'webp');
    await store.delete(first.listings[0].image_key);assert.equal(objects.size,0);
  }finally{
    try{store?.close();}finally{await new Promise(resolve=>server.close(resolve));}
  }
});

test('rejects broken identity, event, status, field and duplicate relationships',()=>{
  for(const source of [
    {...fixture(),user_id:'not-a-uuid'},
    {...fixture(),created_at:'2026-02-30T00:00:00Z'},
    {...fixture(),title:'x'.repeat(81)},
    {...fixture(),status:'deleted'},
    {...fixture(),category:'unknown'},
    {...fixture(),extra:'unreviewed'},
    {...fixture(),category:'Мероприятия',is_event:true,event_date:'2026-02-31',event_time:'10:00',event_type:'open'},
    {...fixture(),category:'Мероприятия',is_event:true,event_date:'2026-12-01',event_time:'29:99:99',event_type:'open'},
    {...fixture(),is_event:false,max_seats:1},
  ])assert.equal(mapLegacyListings([source],{profiles}).ok,false);
  const duplicate=fixture();
  assert.equal(mapLegacyListings([duplicate,duplicate],{profiles}).code,'DUPLICATE_LISTING_ID');
});

test('listing mapper, source queue and target schema remain wired into the YDB rehearsal',()=>{
  const target=readFileSync(new URL('../app/backend/schema/01_listings.yql',import.meta.url),'utf8');
  const cityMigration=readFileSync(new URL('../app/backend/schema/39_listing_city_source_parity.yql',import.meta.url),'utf8');
  const ydbWorkflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  const queueMigration=readFileSync(new URL('../../supabase/migrations/20261110210025_add_persistent_listing_image_review_queue.sql',import.meta.url),'utf8');
  const mediaIntegration=readFileSync(new URL('./integration-synthetic-listing-media-import.mjs',import.meta.url),'utf8');
  const ydbImporter=readFileSync(new URL('./listing-ydb-import.mjs',import.meta.url),'utf8');
  for(const column of ['id','user_id','school_id','title','description','category','price_text','is_event','event_date','event_time','event_type','max_seats','image_key','photo_status','status','created_at'])
    assert.match(target,new RegExp(`\\b${column}\\s+`));
  assert.match(queueMigration,/create table if not exists private\.listing_image_moderation_queue/i);
  assert.match(queueMigration,/image_path text not null/i);
  assert.match(cityMigration,/ALTER TABLE fam_listings ADD COLUMN city Utf8\?;/);
  assert.ok(ydbWorkflow.includes('39_listing_city_source_parity.yql'));
  assert.ok(ydbWorkflow.includes('integration-synthetic-listing-media-import.mjs'));
  assert.ok(mediaIntegration.includes("city:'Synthetic City'"));
  assert.ok(mediaIntegration.includes("import {exportPublicListings} from './listing-source-export.mjs'"));
  assert.ok(mediaIntegration.includes('await exportPublicListings('), 'the YDB rehearsal covers source export through target import');
  assert.ok(mediaIntegration.includes('importLinkedListingBatches(listingImporter,mapped,1)'));
  assert.match(ydbImporter,/city IS NULL AS city_is_null/);
  assert.match(mediaIntegration,/synthetic listing image transaction interruption/);
  assert.match(mediaIntegration,/YDB_SYNTHETIC_LISTING_MEDIA_IMPORT_PASS/);
});


test('more than 500 photos export and import in bounded chunks with global reference checks',async()=>{
  const sources=Array.from({length:501},()=>{
    const id=randomUUID();
    return {...fixture(),id,photo_status:'approved',
      image_url:`https://storage.example/storage/v1/object/public/listings-images/listing_${user}_${id}.png`};
  });
  const objects=new Map(),keys=new Map(),bytes=Buffer.from('synthetic image');
  let reads=0;
  const store={
    async put({idempotencyKey,sourceSha256}){
      if(!keys.has(idempotencyKey))keys.set(idempotencyKey,`pending/${user}/${randomUUID()}.webp`);
      const key=keys.get(idempotencyKey),created=!objects.has(key);
      if(created)objects.set(key,bytes);
      return {key,created,contentType:'image/webp',bytes:bytes.length,
        sha256:createHash('sha256').update(bytes).digest('hex'),sourceSha256};
    },
    async get(key){return objects.get(key);},
    async delete(key){objects.delete(key);},
  };
  const options={profiles,sourceOrigin:'https://storage.example',mediaStore:store,
    async readSourceObject(){reads++;return {bytes,contentType:'image/png'};}};
  const duplicate=[...sources];duplicate[500]={...duplicate[500],image_url:duplicate[0].image_url};
  assert.equal((await mapLegacyListingsWithMedia(duplicate,options)).code,'INVALID_LISTING_IMAGE_REFERENCE');
  assert.equal(reads,0);
  const mapped=await mapLegacyListingsWithMedia(sources,options);
  assert.equal(mapped.ok,true);assert.equal(mapped.listing_media.length,501);assert.equal(objects.size,501);
  let count=0;
  const result=await importLinkedListingBatches({async importBatch(chunk){
    assert.ok(chunk.listings.length<=100);
    assert.equal(chunk.listing_media.length,chunk.listings.length);
    count+=chunk.listings.length;
    return {ok:true,inserted:chunk.listings.length,unchanged:0};
  }},mapped);
  assert.deepEqual([result.inserted,count],[501,501]);
  // A later failure must preserve previously staged objects.
  let attempts=0;
  const failed=await mapLegacyListingsWithMedia(sources,{...options,readSourceObject:async()=>{
    if(++attempts===1001)throw Error('synthetic failure');
    return {bytes,contentType:'image/png'};
  }});
  assert.equal(failed.code,'LISTING_MEDIA_TRANSFER_FAILED');assert.equal(objects.size,501);
  const fresh=Array.from({length:500},()=>{
    const id=randomUUID();
    return {...fixture(),id,photo_status:'approved',
      image_url:`https://storage.example/storage/v1/object/public/listings-images/listing_${user}_${id}.png`};
  });
  attempts=0;
  const mixed=await mapLegacyListingsWithMedia([sources[0],...fresh],{...options,readSourceObject:async()=>{
    if(++attempts===1001)throw Error('synthetic failure');
    return {bytes,contentType:'image/png'};
  }});
  assert.equal(mixed.code,'LISTING_MEDIA_TRANSFER_FAILED');
  assert.equal(objects.size,1000,'retain copies for concurrent retries');
  const limited=await mapLegacyListingsWithMedia(fresh,{...options,maxTotalBytes:bytes.length*2});
  assert.equal(limited.code,'LISTING_MEDIA_TRANSFER_FAILED');
  assert.equal(objects.size,1000,'byte budget failure preserves staged copies');
  const before=reads;
  assert.equal((await mapLegacyListingsWithMedia(sources,{...options,maxTotalBytes:-1})).code,'INVALID_LISTING_MEDIA_INPUT');
  assert.equal(reads,before);
  const duplicatedMedia={...mapped,listing_media:mapped.listing_media.map(row=>({...row}))};
  duplicatedMedia.listing_media[1].image_key=duplicatedMedia.listing_media[0].image_key;
  const rejected=await importLinkedListingBatches({async importBatch(){throw Error('must not write');}},duplicatedMedia);
  assert.equal(rejected.code,'INVALID_LISTING_MEDIA_IMPORT_ROW');
});

test('malformed source references fail before reading and invalid store responses are accounted for',async()=>{
  const key='pending/'+user+'/'+owner+'.webp';
  const source={...fixture(),photo_status:'approved',
    image_url:'https://storage.example/storage/v1/object/public/listings-images/listing_'+user+'_'+owner+'.png'};
  const removed=[];let reads=0;
  const options={profiles,sourceOrigin:'https://storage.example',
    async readSourceObject(){reads++;return {bytes:Buffer.from('synthetic'),contentType:'image/png'};},
    mediaStore:{async put(){return {created:true,key,contentType:'invalid'};},
      async get(){throw Error('unexpected');},async delete(value){removed.push(value);}}};
  assert.equal((await mapLegacyListingsWithMedia([{...fixture(),image_url:42}],options)).code,'INVALID_LISTING_IMAGE_REFERENCE');
  assert.equal(reads,0);
  const invalid=await mapLegacyListingsWithMedia([source],options);
  assert.equal(invalid.code,'LISTING_MEDIA_TRANSFER_FAILED');
  assert.deepEqual(removed,[]);
  options.mediaStore.put=async()=>({created:true,key:'foreign/private.webp'});
  const unknown=await mapLegacyListingsWithMedia([source],options);
  assert.equal(unknown.code,'LISTING_MEDIA_TRANSFER_FAILED');
  assert.equal(unknown.staged_media_may_remain,true);
  assert.equal(removed.length,0,'never delete a foreign or concurrently used key');
});
