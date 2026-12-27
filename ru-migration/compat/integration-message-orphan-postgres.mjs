import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPostgresMessageSnapshotReader, exportLegacyMessages } from './message-source-export.mjs';
import { legacyMessageReviewDigest } from './message-migration.mjs';
import { createPostgresAgentEventArchiveReader } from './legacy-agent-event-archive.mjs';
import { createPostgresLegacyProfileSnapshotReader } from './legacy-profile-source-export.mjs';
import { exportLegacySchoolCatalog } from './school-catalog-source-export.mjs';

if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL required');
const config={host:'127.0.0.1',port:55432,user:'postgres',password:'synthetic-local-only'};
const database='synthetic_orphan_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({...config,database:'synthetic_famru'});
const pool=new pg.Pool({...config,database});
const listing=randomUUID(),missing=randomUUID(),sender=randomUUID(),receiver=randomUUID(),id=randomUUID();
const role='synthetic_reader_'+randomUUID().replaceAll('-','');
let restricted,roleCreated=false;
try{
  await control.query('CREATE DATABASE "'+database+'"');
  await pool.query('CREATE TABLE public.listings(id uuid PRIMARY KEY); CREATE TABLE public.messages(id uuid PRIMARY KEY,sender_id uuid,receiver_id uuid,listing_id uuid,body text,is_read boolean,created_at timestamptz)');
  await pool.query('INSERT INTO public.listings VALUES($1)',[listing]);
  await pool.query('INSERT INTO public.messages VALUES($1,$2,$3,$4,$5,true,$6)',
    [id,sender,receiver,missing,'Синтетическая история','2026-11-20T10:00:00.123456Z']);
  const reader=createPostgresMessageSnapshotReader(pool);
  assert.equal((await reader.verifyMissingListings([listing])).code,'HISTORICAL_LISTING_STILL_EXISTS');
  assert.equal((await reader.verifyMissingListings([missing])).ok,true);
  const snapshot=await reader.readSnapshot();
  assert.equal(snapshot.ok,true);
  const digest=legacyMessageReviewDigest(snapshot.messages[0]);
  const result=await exportLegacyMessages({snapshotReader:reader,
    profiles:[sender,receiver].map(user_id=>({user_id,school_id:'synthetic-school'})),listings:[],
    reviewManifest:[{source_id:id,source_sha256:digest,decision:'approved'}],
    orphanListingReviews:[{source_id:id,source_sha256:digest,listing_id:missing,school_id:'synthetic-school',
      decision:'retain_historical_reference'}]});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.mapping.rows[0].listing_id,missing);
  await pool.query('ALTER TABLE public.listings ENABLE ROW LEVEL SECURITY; CREATE POLICY hidden ON public.listings USING (false)');
  await control.query(`CREATE ROLE "${role}" LOGIN PASSWORD 'synthetic-local-only'`); roleCreated=true;
  await pool.query('GRANT SELECT ON public.listings TO "'+role+'"');
  restricted=new pg.Pool({...config,database,user:role});
  assert.equal((await restricted.query('SELECT id FROM public.listings')).rows.length,0);
  assert.equal((await createPostgresMessageSnapshotReader(restricted).verifyMissingListings([listing])).code,
    'HISTORICAL_LISTING_CHECK_FAILED','RLS-hidden rows must never be treated as deleted');
  // A restricted role can see an empty result under RLS. Each standalone
  // exporter must reject that snapshot instead of treating it as complete.
  await pool.query(`CREATE SCHEMA auth; CREATE SCHEMA private;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY);
    CREATE TABLE public.schools(id text PRIMARY KEY, name text, city text);
    CREATE TABLE private.fam_agent_task_events(id bigint PRIMARY KEY, task_id uuid, event_type text, actor text,
      summary text, metadata jsonb, created_at timestamptz);
    INSERT INTO public.schools VALUES ('synthetic-school','Synthetic school',NULL);
    INSERT INTO private.fam_agent_task_events VALUES (1,gen_random_uuid(),'completed','system','synthetic',NULL,now());
    ALTER TABLE public.schools ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    ALTER TABLE private.fam_agent_task_events ENABLE ROW LEVEL SECURITY;
    CREATE POLICY hidden_school ON public.schools USING (false);
    CREATE POLICY hidden_profile ON public.profiles USING (false);
    CREATE POLICY hidden_event ON private.fam_agent_task_events USING (false);
    GRANT USAGE ON SCHEMA auth, private TO "${role}";
    GRANT SELECT ON auth.users, public.profiles, public.schools, private.fam_agent_task_events TO "${role}";`);
  assert.equal((await restricted.query('SELECT id FROM public.schools')).rows.length,0);
  assert.equal((await exportLegacySchoolCatalog({pool:restricted})).ok,false);
  assert.equal((await createPostgresAgentEventArchiveReader(restricted).readSnapshot()).ok,false);
  // PostgreSQL raises for an RLS-protected relation even when no rows exist.
  assert.equal((await createPostgresLegacyProfileSnapshotReader(restricted).readSnapshot()).ok,false);
  console.log('POSTGRES_STANDALONE_RLS_PASS: restricted exports fail closed');
  console.log('POSTGRES_HISTORICAL_MESSAGE_PASS: source absence and reviewed reference');
}finally{
  if(restricted)await restricted.end();
  await pool.end();
  await control.query('DROP DATABASE IF EXISTS "'+database+'"').catch(()=>{});
  if(roleCreated)await control.query('DROP ROLE IF EXISTS "'+role+'"').catch(()=>{});
  await control.end();
}
