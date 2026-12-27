import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {mapLegacyListings} from './listing-migration.mjs';
import {mapLegacyFavorites} from './favorite-migration.mjs';
import {mapLegacyMessages,legacyMessageReviewDigest} from './message-migration.mjs';
import {mapLegacyNotificationReads} from './notification-read-migration.mjs';
import {createListingYdbImporter} from './listing-ydb-import.mjs';
import {createFavoriteYdbImporter} from './favorite-ydb-import.mjs';
import {createMessageYdbImporter} from './message-ydb-import.mjs';
import {createNotificationReadYdbImporter,toYdbTimestamp} from './notification-read-ydb-import.mjs';

// Run only against the disposable loopback YDB created by local-staging/run.sh.
// Linked profiles are synthetic prerequisites. No source credentials or live data.
const driver=new Driver('grpc://127.0.0.1:2136/local');
const issuer='https://synthetic-linked-'+randomUUID()+'.invalid';
const school='synthetic-'+randomUUID(), owner=randomUUID(), reader=randomUUID(), listing=randomUUID();
const stamp='2026-11-29T13:14:15.123456Z';
const profiles=[owner,reader].map(user_id=>({user_id,school_id:school}));
const sourceListing={id:listing,user_id:owner,title:'Синтетическое объявление',category:'Учёба',
  description:'Проверка связанных данных',price_text:'0',status:'active',created_at:stamp,image_url:null,
  city:'Synthetic City',school_id:school,is_event:false,max_seats:0,event_date:null,event_time:null,
  event_type:null,moderation_status:'approved',photo_status:'none'};
const favorite={id:randomUUID(),user_id:reader,listing_id:listing,created_at:stamp};
const message={id:randomUUID(),sender_id:reader,receiver_id:owner,listing_id:listing,body:'Синтетическое сообщение',is_read:true,created_at:stamp};
const notification={user_id:reader,notification_key:'synthetic-'+randomUUID(),read_at:stamp};
const messagePlan=rows=>mapLegacyMessages(rows,{profiles,listings:[{listing_id:listing,owner_id:owner,school_id:school}],
  reviewManifest:rows.map(row=>({source_id:row.id,source_sha256:legacyMessageReviewDigest(row),decision:'approved'}))});
const listingPlan=mapLegacyListings([sourceListing],{profiles});
const favoritePlan=mapLegacyFavorites([favorite],{profiles:profiles.map(({user_id})=>({user_id})),listings:[{listing_id:listing}]});
const messages=messagePlan([message]);
const reads=mapLegacyNotificationReads([notification]);
for(const plan of [listingPlan,favoritePlan,messages,reads])assert.equal(plan.ok,true,JSON.stringify(plan));
assert.equal(mapLegacyFavorites([favorite],{profiles:[],listings:[{listing_id:listing}]}).code,'FAVORITE_LINK_MISMATCH');
assert.equal(mapLegacyMessages([message],{profiles,listings:[],reviewManifest:[]}).code,'MESSAGE_REVIEW_REQUIRED');

try{
  await driver.ready();
  const client=query(driver);
  const sql=(strings,...values)=>{const s=client(strings,...values);s.on('error',()=>{});return s;};
  sql.begin=client.begin.bind(client);
  for(const user of [owner,reader])await sql`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active)
    VALUES (${issuer},${user},${user},${school},'student',true);`;
  const importers=[createListingYdbImporter(sql),createFavoriteYdbImporter(sql),createMessageYdbImporter(sql),
    createNotificationReadYdbImporter(sql)];
  const plans=[listingPlan,favoritePlan,messages,reads];
  // Dependent writes must fail before their parent listing exists.
  assert.equal((await importers[1].importBatch(favoritePlan)).ok,false);
  assert.equal((await importers[2].importBatch(messages)).code,'MESSAGE_TARGET_LISTING_SCOPE_MISMATCH');
  for(let i=0;i<plans.length;i++){
    const result=await importers[i].importBatch(plans[i]);
    assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.inserted,1);
    assert.equal(result.live_import_authorized,false);
  }
  for(let i=0;i<plans.length;i++){
    const result=await importers[i].importBatch(plans[i]);
    assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.unchanged,1);assert.equal(result.inserted,0);
  }
  const timestamp=toYdbTimestamp(stamp);
  assert.equal((await sql`SELECT id FROM fam_listings WHERE id=${listing} AND user_id=${owner} AND school_id=${school}
    AND created_at=CAST(${timestamp} AS Timestamp);`)[0].length,1);
  assert.equal((await sql`SELECT listing_id FROM fam_favorites WHERE user_id=${reader} AND listing_id=${listing}
    AND legacy_source_id=${favorite.id} AND created_at=CAST(${timestamp} AS Timestamp);`)[0].length,1);
  assert.equal((await sql`SELECT id FROM fam_messages WHERE id=${message.id} AND sender_id=${reader}
    AND receiver_id=${owner} AND listing_id=${listing} AND school_id=${school} AND body=${message.body}
    AND is_read=true AND created_at=CAST(${timestamp} AS Timestamp);`)[0].length,1);
  assert.equal((await sql`SELECT user_id FROM fam_notification_reads WHERE user_id=${reader}
    AND notification_key=${notification.notification_key} AND read_at=CAST(${timestamp} AS Timestamp);`)[0].length,1);
  // A later conflicting message must roll back an earlier insertion in the same batch.
  const earlier={...message,id:randomUUID(),created_at:'2026-11-28T13:14:15.123456Z'};
  const conflict={...message,body:'Изменённый текст'};
  const result=await importers[2].importBatch(messagePlan([earlier,conflict]));
  assert.equal(result.code,'MESSAGE_TARGET_CONFLICT',JSON.stringify(result));
  assert.equal((await sql`SELECT id FROM fam_messages WHERE id=${earlier.id};`)[0].length,0);
  console.log('YDB_SYNTHETIC_LINKED_MIGRATION_PASS: listing, favorite, reviewed message, notification read; links, microseconds, replay and transaction rollback');
}finally{await driver.close();}
