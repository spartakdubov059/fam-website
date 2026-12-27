import assert from 'node:assert/strict';
import {makeSyntheticRestartVerification} from './synthetic-security-review-fixture.mjs';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {MIGRATION_SOURCE_CATALOG,inspectMigrationSourceCatalog} from './coordinated-migration-catalog.mjs';
import {withCoordinatedSourceSnapshot} from './coordinated-source-snapshot.mjs';
import {createPostgresRestartSourceReader,reviewRestartSource} from './restart-source-disposition.mjs';
import {createPostgresSchoolCatalogPageReader,createPostgresSchoolAgentReportReader} from './postgres-catalog-report-readers.mjs';
import {exportPublicSchoolCatalog} from './school-catalog-source-export.mjs';
import {exportPrivateSchoolAgentReports} from './school-agent-report-source-export.mjs';
import {legacySchoolAgentReportDigest} from './school-agent-report-migration.mjs';
import {createPostgresListingSnapshotReader} from './listing-source-export.mjs';

if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,user:'postgres',password:'synthetic-local-only'};
const database='synthetic_catalog_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({...base,database:'synthetic_famru'});
const pool=new pg.Pool({...base,database,max:5});
try{
  await control.query('CREATE DATABASE '+database);
  await pool.query('CREATE SCHEMA private; CREATE SCHEMA auth; CREATE TABLE auth.users(id text);');
  // This fixture checks relation coverage only, not production column schemas.
  for(const {table} of MIGRATION_SOURCE_CATALOG){
    if(table==='public.schools')await pool.query('CREATE TABLE public.schools(id text PRIMARY KEY,name text,city text)');
    else if(table==='public.listings')await pool.query(`CREATE TABLE public.listings(id uuid PRIMARY KEY,user_id uuid,title text,
      category text,description text,price_text text,status text,created_at timestamptz,image_url text,city text,school_id text,
      is_event boolean,max_seats int,event_date date,event_time time,event_type text,moderation_status text,photo_status text)`);
    else if(table==='private.listing_image_moderation_queue')await pool.query(`CREATE TABLE private.listing_image_moderation_queue(
      id uuid PRIMARY KEY,listing_id uuid,user_id uuid,image_path text,status text,created_at timestamptz)`);
    else if(table==='private.fam_agent_school_daily_reports')await pool.query(`CREATE TABLE private.fam_agent_school_daily_reports(
      school_id text,report_date date,generated_at timestamptz,metrics jsonb,summary text,PRIMARY KEY(school_id,report_date))`);
    else await pool.query('CREATE TABLE '+table+' (id text PRIMARY KEY, payload jsonb)');
  }
  const report={school_id:'synthetic-school',report_date:'2026-12-03',generated_at:'2026-12-03T12:00:00.123456Z',
    metrics:{listings:{active:1,new_24h:0},safety:{unreviewed:0,high_unreviewed:0},
      account_requests:{deletion_pending:0,active_suspensions:0},ideas:{awaiting_council:0},agent_proposals:{pending:0}}};
  await pool.query("INSERT INTO public.schools VALUES ('synthetic-school','Синтетическая школа',NULL)");
  await pool.query('INSERT INTO private.fam_agent_school_daily_reports VALUES ($1,$2,$3,$4,$5)',
    [report.school_id,report.report_date,report.generated_at,report.metrics,'not exported']);
  const listing=randomUUID(),user=randomUUID(),queue=randomUUID();
  await pool.query(`INSERT INTO public.listings(id,user_id,title,category,description,price_text,status,created_at,school_id,
    is_event,max_seats,event_date,event_time,moderation_status,photo_status)
    VALUES($1,$2,'Синтетическое событие','Мероприятия','Описание','0','active',now(),'synthetic-school',true,1,
      '2026-12-20','12:30','approved','pending')`,[listing,user]);
  await pool.query(`INSERT INTO private.listing_image_moderation_queue VALUES($1,$2,$3,'synthetic.webp','queued',now())`,
    [queue,listing,user]);
  const listings=await createPostgresListingSnapshotReader(pool).readSnapshot({pageSize:1});
  assert.equal(listings.ok,true,JSON.stringify(listings));assert.equal(listings.listings[0].event_date,'2026-12-20');
  assert.equal(listings.imageQueue.length,1);
  await pool.query(`INSERT INTO private.listing_image_moderation_queue VALUES($1,$2,$3,'other.webp','queued',now())`,
    [randomUUID(),listing,user]);
  assert.equal((await createPostgresListingSnapshotReader(pool).readSnapshot({pageSize:1})).code,'LISTING_IMAGE_QUEUE_AMBIGUOUS');
  const task='private.fam_agent_tasks';
  await pool.query("INSERT INTO private.fam_agent_tasks VALUES ('synthetic-task','{\"state\":\"claimed\"}')");
  assert.equal((await inspectMigrationSourceCatalog(pool)).ok,true);
  await pool.query('CREATE TABLE public.unreviewed(id text)');
  const unknown=await inspectMigrationSourceCatalog(pool);
  assert.deepEqual(unknown.unexpected,['public.unreviewed']);
  await pool.query('DROP TABLE public.unreviewed');
  const reader=createPostgresRestartSourceReader(pool);
  const original=await reader.inspect(task);
  assert.equal(original.row_count,1);
  const decision={table:task,source_digest:original.source_digest,reviewed_by:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    disposition:'rebuild_without_replay'};
  const verification=makeSyntheticRestartVerification([decision],decision.reviewed_by);
  await withCoordinatedSourceSnapshot(pool,async scoped=>{
    assert.equal((await inspectMigrationSourceCatalog(scoped)).ok,true);
    const schools=await exportPublicSchoolCatalog({readPage:createPostgresSchoolCatalogPageReader(scoped)});
    assert.equal(schools.ok,true,JSON.stringify(schools));assert.equal(schools.row_count,1);
    const reports=await exportPrivateSchoolAgentReports({reader:createPostgresSchoolAgentReportReader(scoped),reviewManifest:[{
      school_id:report.school_id,report_date:report.report_date,source_digest:legacySchoolAgentReportDigest(report),
      decision:'retain',reviewed_by:decision.reviewed_by,small_group_reviewed:true}]});
    assert.equal(reports.ok,true,JSON.stringify(reports));assert.equal(reports.mapping.reports.length,1);
    const snapshotReader=createPostgresRestartSourceReader(scoped);
    assert.equal((await reviewRestartSource({reader:snapshotReader,table:task,decision,verification})).ok,true);
    await pool.query("UPDATE private.fam_agent_tasks SET payload='{\"state\":\"changed\"}' WHERE id='synthetic-task'");
    assert.equal((await snapshotReader.inspect(task)).source_digest,original.source_digest);
  });
  assert.equal((await reviewRestartSource({reader,table:task,decision,verification})).code,'RESTART_SOURCE_CHANGED_OR_UNVERIFIED');
  console.log('POSTGRES_MIGRATION_CATALOG_PASS: relation scope, unknown relation refusal, snapshot-bound restart review and drift rejection');
}finally{await pool.end();await control.end();}
