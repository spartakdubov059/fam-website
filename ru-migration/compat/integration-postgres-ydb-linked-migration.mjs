import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportCoordinatedSources} from './coordinated-source-exports.mjs';
import {createPostgresListingSnapshotReader,exportPublicListings} from './listing-source-export.mjs';
import {createPostgresFavoriteSnapshotReader,exportLegacyFavorites} from './favorite-source-export.mjs';
import {createPostgresMessageSnapshotReader,exportLegacyMessages} from './message-source-export.mjs';
import {createPostgresNotificationReadSnapshotReader,exportLegacyNotificationReads} from './notification-read-source-export.mjs';
import {legacyMessageReviewDigest} from './message-migration.mjs';
import {rehearseSyntheticLinkedMigration} from './synthetic-linked-rehearsal.mjs';

if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1'||process.env.FAM_RU_SYNTHETIC_LINKED_YDB!=='1')
  throw Error('Disposable PostgreSQL and YDB only');
const base={host:'127.0.0.1',port:55432,user:'postgres',password:'synthetic-local-only'};
const database='synthetic_linked_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({...base,database:'synthetic_famru'});
const admin=new pg.Pool({...base,database,max:4});
const reader=new pg.Pool({...base,database,user:'synthetic_linked_reader',password:'synthetic-linked-only',max:4});
const driver=new Driver('grpc://127.0.0.1:2136/local');
const owner=randomUUID(),visitor=randomUUID(),listing=randomUUID(),favorite=randomUUID(),message=randomUUID();
const school='synthetic-'+randomUUID(),issuer='https://synthetic-linked-'+randomUUID()+'.invalid';
const stamp='2026-11-29T13:14:15.123456Z',key='synthetic-'+randomUUID();
const profiles=[owner,visitor].map(user_id=>({user_id,school_id:school}));
const listingLinks=[{listing_id:listing,owner_id:owner,school_id:school}];
const sourceMessage={id:message,sender_id:visitor,receiver_id:owner,listing_id:listing,body:'Синтетическое сообщение',is_read:true,created_at:stamp};
try{
  await control.query('CREATE DATABASE '+database);
  await admin.query(`CREATE SCHEMA private;
    CREATE TABLE public.listings(id uuid PRIMARY KEY,user_id uuid,title text,category text,description text,price_text text,
      status text,created_at timestamptz,image_url text,city text,school_id text,is_event boolean,max_seats int,
      event_date date,event_time time,event_type text,moderation_status text,photo_status text);
    CREATE TABLE private.listing_image_moderation_queue(id uuid PRIMARY KEY,listing_id uuid,user_id uuid,image_path text,
      status text,created_at timestamptz);
    CREATE TABLE public.favorites(id uuid PRIMARY KEY,user_id uuid,listing_id uuid,created_at timestamptz);
    CREATE TABLE public.messages(id uuid PRIMARY KEY,sender_id uuid,receiver_id uuid,listing_id uuid,body text,
      is_read boolean,created_at timestamptz);
    CREATE TABLE public.notification_reads(user_id uuid,notification_key text,read_at timestamptz);
    CREATE ROLE synthetic_linked_reader LOGIN PASSWORD 'synthetic-linked-only';
    GRANT USAGE ON SCHEMA public,private TO synthetic_linked_reader;
    GRANT SELECT ON ALL TABLES IN SCHEMA public,private TO synthetic_linked_reader;`);
  await admin.query(`INSERT INTO public.listings(id,user_id,title,category,description,price_text,status,created_at,school_id,
    is_event,max_seats,moderation_status,photo_status) VALUES($1,$2,'Учебник','Учёба','Синтетическое описание','0',
    'active',$3,$4,false,0,'approved','none')`,[listing,owner,stamp,school]);
  await admin.query('INSERT INTO public.favorites VALUES($1,$2,$3,$4)',[favorite,visitor,listing,stamp]);
  await admin.query('INSERT INTO public.messages VALUES($1,$2,$3,$4,$5,$6,$7)',
    [message,visitor,owner,listing,sourceMessage.body,true,stamp]);
  await admin.query('INSERT INTO public.notification_reads VALUES($1,$2,$3)',[visitor,key,stamp]);
  const jobs=[
    {tables:['public.listings','private.listing_image_moderation_queue'],async export(pool){
      const result=await exportPublicListings({snapshotReader:createPostgresListingSnapshotReader(pool),profiles});
      // A concurrent source change must not enter the remaining exports.
      await admin.query('UPDATE public.messages SET body=$1 WHERE id=$2',['Изменено после снимка',message]);
      return result;
    }},
    {tables:['public.favorites'],export:pool=>exportLegacyFavorites({
      snapshotReader:createPostgresFavoriteSnapshotReader(pool),profiles:profiles.map(({user_id})=>({user_id})),
      listings:[{listing_id:listing}]})},
    {tables:['public.messages'],export:pool=>exportLegacyMessages({snapshotReader:createPostgresMessageSnapshotReader(pool),
      profiles,listings:listingLinks,reviewManifest:[{source_id:message,source_sha256:legacyMessageReviewDigest(sourceMessage),decision:'approved'}]})},
    {tables:['public.notification_reads'],export:pool=>exportLegacyNotificationReads({
      snapshotReader:createPostgresNotificationReadSnapshotReader(pool)})}
  ];
  const batch=await exportCoordinatedSources({pool:reader,requiredTables:jobs.flatMap(j=>j.tables),jobs});
  assert.equal(batch.ok,true,JSON.stringify(batch));assert.equal(batch.live_import_authorized,false);
  assert.equal(batch.exports[2].mapping.rows[0].body,sourceMessage.body);
  await driver.ready();
  const client=query(driver);
  const sql=(strings,...values)=>{const s=client(strings,...values);s.on('error',()=>{});return s;};
  sql.begin=client.begin.bind(client);
  // Synthetic linked profiles represent the separately verified account-link precondition.
  for(const user of [owner,visitor])await sql`INSERT INTO fam_user_profiles(issuer,subject,user_id,school_id,role,active)
    VALUES(${issuer},${user},${user},${school},'student',true);`;
  const plans=batch.exports.map(x=>x.mapping),runId='synthetic-linked-'+randomUUID();
  const interrupted=await rehearseSyntheticLinkedMigration({sql,runId,plans,async afterImport(step){
    if(step==='favorites')throw Error('synthetic process interruption before checkpoint');
  }});
  assert.equal(interrupted.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
  const resumedDriver=new Driver('grpc://127.0.0.1:2136/local');
  try{
    await resumedDriver.ready();const resumedClient=query(resumedDriver);
    const resumed=(strings,...values)=>{const s=resumedClient(strings,...values);s.on('error',()=>{});return s;};
    resumed.begin=resumedClient.begin.bind(resumedClient);
    const result=await rehearseSyntheticLinkedMigration({sql:resumed,runId,plans});
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal((await rehearseSyntheticLinkedMigration({sql:resumed,runId,plans})).ok,true);
    const changed=structuredClone(plans);changed[2].rows[0].body='Изменённый текст';
    assert.equal((await rehearseSyntheticLinkedMigration({sql:resumed,runId,plans:changed})).code,'LINKED_MANIFEST_MISMATCH');
    // Delete only this run's synthetic favorite to model target corruption.
    await resumed`DELETE FROM fam_favorites WHERE user_id=${visitor} AND listing_id=${listing};`;
    assert.equal((await rehearseSyntheticLinkedMigration({sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISSING');
  }finally{await resumedDriver.close();}
  const stored=(await sql`SELECT body,created_at=CAST(${stamp} AS Timestamp) AS exact_time FROM fam_messages WHERE id=${message};`)[0];
  assert.deepEqual(stored,[{body:sourceMessage.body,exact_time:true}]);
  console.log('POSTGRES_YDB_LINKED_MIGRATION_PASS: shared source snapshot, reviewed message, real writers and idempotent replay');
}finally{await Promise.allSettled([reader.end(),admin.end(),control.end(),driver.close()]);}
