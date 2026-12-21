import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {createPostgresAvatarQueueReader,exportLegacyAvatarQueue} from './avatar-queue-source-export.mjs';
import {legacyAvatarQueueDigest} from './avatar-review-migration.mjs';
if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,database:'synthetic_famru'};
const admin=new pg.Pool({...base,user:'postgres',password:'synthetic-local-only'});
const reader=new pg.Pool({...base,user:'synthetic_avatar_reader',password:'synthetic-avatar-only'});
const user=randomUUID(),id=randomUUID(),time='2026-11-24T11:00:00.123456Z';
const row={id,user_id:user,image_path:`${user}/avatar_${user}_upload.webp`,status:'processing',attempts:2,
  next_attempt_at:time,locked_until:null,last_reason_code:null,last_reason:null,created_at:time,updated_at:time};
try{
  await admin.query(`ALTER TABLE public.profiles ADD COLUMN pending_avatar_request_id uuid;
    CREATE TABLE private.avatar_image_moderation_queue(id uuid PRIMARY KEY,user_id uuid,image_path text,status text,
      attempts integer,next_attempt_at timestamptz,locked_until timestamptz,last_reason_code text,last_reason text,
      created_at timestamptz,updated_at timestamptz);
    CREATE ROLE synthetic_avatar_reader LOGIN PASSWORD 'synthetic-avatar-only';
    GRANT USAGE ON SCHEMA private TO synthetic_avatar_reader;
    GRANT SELECT ON private.avatar_image_moderation_queue TO synthetic_avatar_reader;
    GRANT SELECT(id,school_id,pending_avatar_request_id) ON public.profiles TO synthetic_avatar_reader;`);
  await admin.query('INSERT INTO public.profiles(id,school_id,email,pending_avatar_request_id) VALUES($1,$2,$3,$4)',
    [user,'synthetic-school','synthetic-avatar@example.invalid',id]);
  const values=Object.values(row);
  await admin.query('INSERT INTO private.avatar_image_moderation_queue VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
  await assert.rejects(reader.query('UPDATE private.avatar_image_moderation_queue SET attempts=0'));
  await assert.rejects(reader.query('SELECT email FROM public.profiles'));
  const snapshotReader=createPostgresAvatarQueueReader(reader);
  const snapshot=await snapshotReader.readSnapshot();
  assert.equal(snapshot.ok,true);
  assert.equal(snapshot.rows[0].created_at,time);
  const config={snapshotReader,reviewManifest:[{queue_id:id,source_sha256:legacyAvatarQueueDigest(row),
    decision:'exclude',reason_code:'privacy_exclusion',reviewed_by:randomUUID(),reviewed_at:'2026-11-25T10:00:00Z'}],
    readSourceObject:async()=>{throw Error('must not read excluded media');},mediaStore:{put(){},get(){},delete(){}}};
  // A reviewed exclusion records the source decision without copying media.
  const excluded=await exportLegacyAvatarQueue(config);
  assert.equal(excluded.code,'AVATAR_QUEUE_SOURCE_EXPORTED',JSON.stringify(excluded));
  assert.equal(excluded.mapping.reviews.length,0);
  assert.deepEqual(excluded.mapping.excluded,[{source_id:id,reason_code:'privacy_exclusion'}]);
  assert.equal(excluded.mapping.source_receipts[0].decision,'exclude');
  await admin.query('UPDATE private.avatar_image_moderation_queue SET attempts=3 WHERE id=$1',[id]);
  assert.equal((await exportLegacyAvatarQueue(config)).code,'AVATAR_REVIEW_MANIFEST_REQUIRED');
  console.log('POSTGRES_AVATAR_QUEUE_PASS: restricted projection, microseconds and changed-row refusal');
}finally{await reader.end();await admin.end();}
