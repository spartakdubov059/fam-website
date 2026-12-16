import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID,createHash} from 'node:crypto';
import {exportCoordinatedSources} from './coordinated-source-exports.mjs';
import {createPostgresSchoolAccountReader,reviewSchoolAccountDisposition} from './school-accounts-disposition.mjs';
import {createPostgresAvatarQueueReader,exportLegacyAvatarQueue} from './avatar-queue-source-export.mjs';
import {legacyAvatarQueueDigest} from './avatar-review-migration.mjs';
if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,database:'synthetic_famru'};
const control=new pg.Pool({...base,user:'postgres',password:'synthetic-local-only'});
const database='synthetic_coordinated_'+randomUUID().replaceAll('-','');
const admin=new pg.Pool({...base,database,user:'postgres',password:'synthetic-local-only'});
const reader=new pg.Pool({...base,database,user:'synthetic_coordinated_reader',password:'synthetic-coordinated-only',max:4});
const user=randomUUID(),queue=randomUUID(),account=randomUUID(),reviewer=randomUUID();
const time='2026-11-24T11:00:00.123456Z',school='synthetic-coordinated-school';
const row={id:queue,user_id:user,image_path:`${user}/avatar_${user}_upload.webp`,status:'queued',attempts:0,
  next_attempt_at:time,locked_until:null,last_reason_code:null,last_reason:null,created_at:time,updated_at:time};
const sha=value=>createHash('sha256').update(value).digest('hex');
const token=sha('fam-ru-avatar-review-v1:'+queue).slice(0,32);
const imageId=`${token.slice(0,8)}-${token.slice(8,12)}-4${token.slice(13,16)}-8${token.slice(17,20)}-${token.slice(20,32)}`;
const bytes=Buffer.from('synthetic source'),target=Buffer.from('synthetic target');
try{
  await control.query('CREATE DATABASE '+database);
  await admin.query(`CREATE SCHEMA private;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY,school_id text,email text,pending_avatar_request_id uuid);
    CREATE TABLE public.school_accounts(id uuid PRIMARY KEY,user_id uuid,school_id uuid,account_name text,
      is_verified boolean,created_at timestamptz);
    CREATE TABLE private.avatar_image_moderation_queue(id uuid PRIMARY KEY,user_id uuid,image_path text,status text,
      attempts integer,next_attempt_at timestamptz,locked_until timestamptz,last_reason_code text,last_reason text,
      created_at timestamptz,updated_at timestamptz);
    CREATE ROLE synthetic_coordinated_reader LOGIN PASSWORD 'synthetic-coordinated-only';
    GRANT USAGE ON SCHEMA private TO synthetic_coordinated_reader;
    GRANT SELECT ON private.avatar_image_moderation_queue,public.school_accounts TO synthetic_coordinated_reader;
    GRANT SELECT(id,school_id,pending_avatar_request_id) ON public.profiles TO synthetic_coordinated_reader;`);
  await admin.query('INSERT INTO public.profiles(id,school_id,email,pending_avatar_request_id) VALUES($1,$2,$3,$4)',
    [user,school,'synthetic-coordinated@example.invalid',queue]);
  const values=Object.values(row);
  await admin.query('INSERT INTO private.avatar_image_moderation_queue VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
  await admin.query('INSERT INTO public.school_accounts VALUES($1,$2,$3,$4,true,$5)',[account,user,randomUUID(),'synthetic',time]);
  const accounts=await createPostgresSchoolAccountReader(reader).readSnapshot();
  assert.equal(accounts.ok,true);
  const decisions=[{source_id:account,source_sha256:accounts.rows[0].source_sha256,reviewed_by:reviewer,
    disposition:'exclude',archive_receipt:null}];
  const batch=await exportCoordinatedSources({pool:reader,
    requiredTables:['public.school_accounts','private.avatar_image_moderation_queue'],jobs:[
      {tables:['public.school_accounts'],async export(pool){
        const result=await reviewSchoolAccountDisposition({snapshotReader:createPostgresSchoolAccountReader(pool),decisions});
        await admin.query('UPDATE public.school_accounts SET is_verified=false WHERE id=$1',[account]);
        return result;
      }},
      {tables:['private.avatar_image_moderation_queue'],export(pool){
        return exportLegacyAvatarQueue({snapshotReader:createPostgresAvatarQueueReader(pool),
          reviewManifest:[{queue_id:queue,source_sha256:legacyAvatarQueueDigest(row),decision:'retain',
            reason_code:null,reviewed_by:reviewer,reviewed_at:'2026-11-25T10:00:00Z'}],
          readSourceObject:async()=>({bytes,contentType:'image/webp'}),
          mediaStore:{async put({sourceSha256}){return {key:`pending/${user}/${imageId}.webp`,
            contentType:'image/webp',bytes:target.length,sha256:sha(target),sourceSha256,created:true};},
            async get(){return target;},async delete(){}}});
      }},
    ]});
  assert.equal(batch.ok,true,JSON.stringify(batch));
  assert.equal(batch.exports[0].source_digest,accounts.snapshot_digest);
  assert.equal(batch.exports[1].mapping.reviews[0].status,'pending');
  const latest=await reviewSchoolAccountDisposition({snapshotReader:createPostgresSchoolAccountReader(reader),decisions});
  assert.equal(latest.code,'SCHOOL_ACCOUNT_REVIEW_REQUIRED');
  assert.equal(batch.live_import_authorized,false);
  console.log('POSTGRES_COORDINATED_PRIVATE_SOURCES_PASS: shared snapshot, reviewed disposition and private pending avatar');
}finally{await reader.end();await admin.end();await control.end();}
