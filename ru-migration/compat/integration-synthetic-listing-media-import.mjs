import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import sharp from 'sharp';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {createS3PendingImageStore} from '../app/backend/media/s3-pending-store.mjs';
import {exportPublicListings} from './listing-source-export.mjs';
import {mapLegacyListings} from './listing-migration.mjs';
import {importLinkedListingBatches} from './linked-row-batches.mjs';
import {verifyStagingInstance,ydbPort} from './local-staging/staging-config.mjs';
import {createListingYdbImporter} from './listing-ydb-import.mjs';

// Synthetic end-to-end rehearsal against disposable YDB and a loopback S3 API.
// It uses generated image bytes only; it cannot authorize a live data import.
const runId=randomUUID(),userId=randomUUID(),listingId=randomUUID(),pendingListingId=randomUUID(),objectId=randomUUID();
const schoolId=`synthetic-listing-media-${runId}`,issuer=`https://synthetic-listing-media-${runId}.invalid`;
const createdAt='2026-11-29T13:14:15.123456Z',sourceOrigin='https://source.synthetic.invalid';
const objects=new Map();
const sourceDigest=(label,rows)=>createHash('sha256').update(JSON.stringify([label,rows])).digest('hex');
const server=createServer(async(request,response)=>{
  try{
    const url=new URL(request.url,'http://127.0.0.1');const [,bucket,...parts]=url.pathname.split('/');
    const key=parts.map(decodeURIComponent).join('/');
    if(bucket!=='fam-synthetic-private'||!request.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')){
      response.writeHead(403,{'content-type':'application/xml'});response.end('<Error><Code>AccessDenied</Code></Error>');return;
    }
    if(request.method==='PUT'){
      const chunks=[];for await(const chunk of request)chunks.push(chunk);const body=Buffer.concat(chunks);
      if(request.headers['x-amz-server-side-encryption']!=='AES256'||request.headers['content-type']!=='image/webp'){
        response.writeHead(400,{'content-type':'application/xml'});response.end('<Error><Code>InvalidRequest</Code></Error>');return;
      }
      if(request.headers['if-none-match']==='*'&&objects.has(key)){
        response.writeHead(412,{'content-type':'application/xml'});response.end('<Error><Code>PreconditionFailed</Code></Error>');return;
      }
      objects.set(key,{body,contentType:'image/webp'});
      response.writeHead(200,{etag:`"${createHash('md5').update(body).digest('hex')}"`});response.end();return;
    }
    if(request.method==='GET'&&key){
      const item=objects.get(key);if(!item){response.writeHead(404,{'content-type':'application/xml'});response.end('<Error><Code>NoSuchKey</Code></Error>');return;}
      response.writeHead(200,{'content-type':item.contentType,'content-length':item.body.length});response.end(item.body);return;
    }
    if(request.method==='DELETE'&&key){objects.delete(key);response.writeHead(204);response.end();return;}
    response.writeHead(400,{'content-type':'application/xml'});response.end('<Error><Code>NotImplemented</Code></Error>');
  }catch{response.writeHead(500,{'content-type':'application/xml'});response.end('<Error><Code>InternalError</Code></Error>');}
});

if(ydbPort!==2136)await verifyStagingInstance();
const driver=new Driver(`grpc://127.0.0.1:${ydbPort}/local`,{'ydb.sdk.enable_discovery':false});let sql,store,connected=false,cleanupKey=null,cleanupPendingKey=null,cleanupPlainId=null;
try{
  await driver.ready();connected=true;const client=query(driver);
  sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  sql.begin=client.begin.bind(client);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  store=createS3PendingImageStore({FAM_RU_S3_ENDPOINT:`http://127.0.0.1:${address.port}`,
    FAM_RU_S3_BUCKET:'fam-synthetic-private',FAM_RU_S3_ACCESS_KEY_ID:'synthetic-access-key',
    FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-secret-key',FAM_RU_S3_REGION:'ru-central1'});
  const image=await sharp({create:{width:24,height:16,channels:3,background:'#345678'}}).png().toBuffer();
  const pendingImage=await sharp({create:{width:20,height:12,channels:3,background:'#876543'}}).jpeg().toBuffer();
  const sourceRow={id:listingId,user_id:userId,title:'Синтетическое объявление с фотографией',category:'Учёба',
    description:'Синтетическая запись для испытания переноса.',price_text:'0',status:'active',created_at:createdAt,
    image_url:`${sourceOrigin}/storage/v1/object/public/listings-images/listing_${userId}_${objectId}.png`,city:'Synthetic City',
    school_id:schoolId,is_event:false,max_seats:0,event_date:null,event_time:null,event_type:null,
    moderation_status:'approved',photo_status:'approved'};
  const pendingQueue={listing_id:pendingListingId,user_id:userId,image_path:`${userId}/listing_${userId}_request-2026.webp`,
    status:'processing',created_at:createdAt};
  const pendingSourceRow={...sourceRow,id:pendingListingId,title:'Синтетическое объявление с ожидающей проверки фотографией',
    status:'hidden',image_url:null,photo_status:'pending'};
  const sourceListings=[sourceRow,pendingSourceRow],sourceQueue=[pendingQueue];
  const snapshot={ok:true,listings:sourceListings,imageQueue:sourceQueue,
    listingsDigest:sourceDigest('fam-ru-public-listings-v1',sourceListings),
    imageQueueDigest:sourceDigest('fam-ru-private-listing-image-queue-v1',sourceQueue),
    snapshotDigest:sourceDigest('fam-ru-listing-source-snapshot-v1',[sourceListings,sourceQueue])};
  const migrate=async()=>{
    const exported=await exportPublicListings({snapshotReader:{async readSnapshot(){return structuredClone(snapshot);}},
      profiles:[{user_id:userId,school_id:schoolId}],sourceOrigin,mediaStore:store,
      readSourceObject:async({bucket,key,userId:requestedOwner})=>{
      assert.equal(requestedOwner,userId);
      if(bucket==='listings-images'){
        assert.equal(key,`listing_${userId}_${objectId}.png`);return {bytes:image,contentType:'image/png'};
      }
      assert.equal(bucket,'listing-images-pending');assert.equal(key,pendingQueue.image_path);
      return {bytes:pendingImage,contentType:'image/jpeg'};
      }});
    assert.equal(exported.ok,true,JSON.stringify(exported));
    assert.equal(exported.source_table,'public.listings');
    assert.equal(exported.row_count,2);
    assert.equal(exported.live_import_authorized,false);
    assert.equal(exported.mapping.live_import_authorized,false);
    return exported.mapping;
  };
  await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${userId},${userId},${schoolId},'student',true);`;
  const listingImporter=createListingYdbImporter(sql);
  const importListingsWithInterruption=async mapped=>{
    let inserts=0;const interrupted=(strings,...values)=>sql(strings,...values);
    interrupted.begin=callback=>sql.begin(tx=>callback((strings,...values)=>{
      if(strings.join('').includes('INSERT INTO fam_listings')&&++inserts===2)
        throw new Error('synthetic listing image transaction interruption');
      return tx(strings,...values);
    }));
    return createListingYdbImporter(interrupted).importBatch(mapped);
  };
  const verify=async (mapped,listingIdToVerify)=>{
    const rows=(await sql`SELECT id,user_id,school_id,image_key,city,photo_status,status,created_at=CAST(${createdAt} AS Timestamp) AS timestamp_matches
      FROM fam_listings WHERE id=${listingIdToVerify};`)[0];
    assert.equal(rows.length,1);const actual=rows[0],expected=mapped.listings.find(row=>row.id===listingIdToVerify);
    assert.deepEqual({id:actual.id,user_id:actual.user_id,school_id:actual.school_id,image_key:actual.image_key,city:actual.city,
      photo_status:actual.photo_status,status:actual.status,timestamp_matches:actual.timestamp_matches},
      {id:listingIdToVerify,user_id:userId,school_id:schoolId,image_key:expected.image_key,city:'Synthetic City',photo_status:'pending',status:'hidden',timestamp_matches:true});
    const pending=(await sql`SELECT user_id,status FROM fam_pending_media WHERE object_key=${expected.image_key};`)[0];
    assert.deepEqual(pending.map(row=>({user_id:row.user_id,status:row.status})),[{user_id:userId,status:'linked'}]);
    const object=objects.get(expected.image_key);assert.ok(object);assert.equal(object.contentType,'image/webp');
    assert.equal((await sharp(object.body).metadata()).format,'webp');
  };
  let mapped=await migrate();assert.equal(mapped.ok,true,JSON.stringify(mapped));
  assert.equal(mapped.live_import_authorized,false);assert.equal(mapped.listings.length,2);
  const firstKey=mapped.listings.find(row=>row.id===listingId).image_key;
  const pendingKey=mapped.listings.find(row=>row.id===pendingListingId).image_key;
  const stagedPendingImage=objects.get(pendingKey);
  assert.ok(stagedPendingImage,'the converted private WebP should be staged before YDB linkage');
  assert.deepEqual(mapped.listing_media.find(row=>row.listing_id===pendingListingId),{
    listing_id:pendingListingId,user_id:userId,image_key:pendingKey,
    source_sha256:createHash('sha256').update(pendingImage).digest('hex'),
    target_sha256:createHash('sha256').update(stagedPendingImage.body).digest('hex'),byte_length:stagedPendingImage.body.length,
    source_review_status:'processing',source_review_created_at:createdAt});
  cleanupKey=firstKey;cleanupPendingKey=pendingKey;
  assert.equal((await importListingsWithInterruption(mapped)).code,'LISTING_IMPORT_ROLLED_BACK');
  assert.equal((await sql`SELECT user_id FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${userId};`)[0].length,1,
    'the previously reconciled synthetic owner profile remains outside the listing transaction');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listingId};`)[0].length,0,'interrupted import rolls back listing');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${pendingListingId};`)[0].length,0,'interrupted import rolls back queued-media listing');
  assert.deepEqual((await sql`SELECT user_id,status FROM fam_pending_media WHERE object_key=${firstKey};`)[0],
    [{user_id:userId,status:'pending'}],'staged media remains safely queued after the listing transaction rolls back');
  assert.deepEqual((await sql`SELECT user_id,status FROM fam_pending_media WHERE object_key=${pendingKey};`)[0],
    [{user_id:userId,status:'pending'}],'queued-review photo remains privately staged for retry');
  mapped=await migrate();assert.equal(mapped.ok,true,JSON.stringify(mapped));
  assert.deepEqual(await importLinkedListingBatches(listingImporter,mapped,1),{
    ok:true,code:'LINKED_LISTING_BATCHES_IMPORTED',inserted:2,unchanged:0,live_import_authorized:false});
  assert.deepEqual(await importLinkedListingBatches(listingImporter,mapped,1),{
    ok:true,code:'LINKED_LISTING_BATCHES_IMPORTED',inserted:0,unchanged:2,live_import_authorized:false});
  await verify(mapped,listingId);await verify(mapped,pendingListingId);
  const plainId=cleanupPlainId=randomUUID();
  const plainSource={...sourceRow,id:plainId,title:'Синтетическое объявление без фотографии',image_url:null,photo_status:'none'};
  const plainMapped=mapLegacyListings([plainSource],{profiles:[{user_id:userId,school_id:schoolId}]});
  assert.equal(plainMapped.ok,true,JSON.stringify(plainMapped));
  assert.deepEqual(await listingImporter.importBatch(plainMapped),{
    ok:true,code:'LISTING_BATCH_IMPORTED',inserted:1,unchanged:0,media_linked:0,live_import_authorized:false});
  assert.deepEqual(await listingImporter.importBatch(plainMapped),{
    ok:true,code:'LISTING_BATCH_IMPORTED',inserted:0,unchanged:1,media_linked:0,live_import_authorized:false});
  const importedPlain=(await sql`SELECT id,user_id,school_id,title,image_key,photo_status,status FROM fam_listings WHERE id=${plainId};`)[0];
  assert.deepEqual(importedPlain.map(({id,user_id:owner,school_id:school,title,image_key,photo_status,status})=>
    ({id,user_id:owner,school_id:school,title,image_key,photo_status,status})),[{
      id:plainId,user_id:userId,school_id:schoolId,title:plainSource.title,image_key:'',photo_status:'none',status:'active'}]);
  const rollbackId='00000000-0000-4000-8000-000000000001';
  const rollbackPlan={...plainMapped,listings:[
    {...plainMapped.listings[0],id:rollbackId,title:'Первая запись должна откатиться'},
    {...plainMapped.listings[0],id:listingId,title:'Конфликт с существующим объявлением'},
  ]};
  assert.equal((await listingImporter.importBatch(rollbackPlan)).code,'LISTING_TARGET_CONFLICT');
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${rollbackId};`)[0].length,0,
    'later conflict rolls back an earlier media-free listing insert');
  const retried=await migrate();assert.equal(retried.ok,true,JSON.stringify(retried));
  assert.equal(retried.listings.find(row=>row.id===listingId).image_key,firstKey,'retry keeps the approved-photo target key');
  assert.equal(retried.listings.find(row=>row.id===pendingListingId).image_key,pendingKey,'retry keeps the queued-photo target key');
  console.log('YDB_SYNTHETIC_LISTING_MEDIA_IMPORT_PASS: text-only transactional insert, exact retry, conflict rollback; public and queued image copy, private S3 readback, owner linkage, pending re-review, hidden listings');
}finally{
  try{if(connected)await sql.begin(async tx=>{
    if(cleanupKey)await tx`DELETE FROM fam_pending_media WHERE object_key=${cleanupKey};`;
    if(cleanupPendingKey)await tx`DELETE FROM fam_pending_media WHERE object_key=${cleanupPendingKey};`;
    await tx`DELETE FROM fam_listings WHERE id=${listingId};`;
    await tx`DELETE FROM fam_listings WHERE id=${pendingListingId};`;
    if(cleanupPlainId)await tx`DELETE FROM fam_listings WHERE id=${cleanupPlainId};`;
    await tx`DELETE FROM fam_user_profiles WHERE issuer=${issuer} AND subject=${userId};`;
  });}
  finally{try{if(store){for(const key of [cleanupKey,cleanupPendingKey])if(key&&objects.has(key))await store.delete(key);store.close();}}
    finally{try{if(server.listening)await new Promise(resolve=>server.close(resolve));}finally{await driver.close();}}}
}
