import {toYdbTimestamp} from './notification-read-ydb-import.mjs';
import {verifySyntheticAgentArchiveInventory} from './synthetic-linked-rehearsal.mjs';
import {createPostgresSubmissionQuotaSnapshotReader,exportLegacySubmissionQuotas} from './submission-quota-source-export.mjs';
import {createPostgresAvatarQueueReader,exportLegacyAvatarQueue} from './avatar-queue-source-export.mjs';
import {legacyAvatarQueueDigest} from './avatar-review-migration.mjs';
import {createAvatarReviewYdbImporter} from './avatar-review-ydb-import.mjs';
import {createPostgresIdeaQueueReader,exportLegacyIdeaQueue} from './idea-queue-source-export.mjs';
import {legacyIdeaQueueDigest} from './idea-queue-reconciliation.mjs';
import {createPostgresAgentIdeaReader,exportLegacyAgentIdeas} from './agent-idea-source-export.mjs';
import {legacyAgentIdeaReviewDigest} from './agent-idea-migration.mjs';
import {createPostgresSchoolAgentReportReader} from './postgres-catalog-report-readers.mjs';
import {exportPrivateSchoolAgentReports} from './school-agent-report-source-export.mjs';
import {legacySchoolAgentReportDigest} from './school-agent-report-migration.mjs';
import {createProfileAvatarYdbImporter} from './profile-avatar-ydb-import.mjs';
import {createPostgresAccountDeletionRequestSnapshotReader,exportLegacyAccountDeletionRequests,legacyAccountDeletionRequestReviewDigest} from './account-deletion-request-source-export.mjs';
import assert from 'node:assert/strict';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {sealSyntheticBackup,openSyntheticBackup} from './synthetic-backup-encryption.mjs';
import {createServer} from 'node:http';
import sharp from 'sharp';
import {backupSyntheticLinkedMedia,decodeSyntheticLinkedMedia,restoreSyntheticLinkedMedia,createSyntheticLinkedMediaAccess} from './synthetic-linked-media-backup.mjs';
import {createS3PendingImageStore} from '../app/backend/media/s3-pending-store.mjs';
import pg from 'pg';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {exportCoordinatedSources} from './coordinated-source-exports.mjs';
import {createPostgresListingSnapshotReader,exportPublicListings} from './listing-source-export.mjs';
import {createPostgresFavoriteSnapshotReader,exportLegacyFavorites} from './favorite-source-export.mjs';
import {createPostgresMessageSnapshotReader,exportLegacyMessages} from './message-source-export.mjs';
import {createPostgresNotificationReadSnapshotReader,exportLegacyNotificationReads} from './notification-read-source-export.mjs';
import {legacyMessageReviewDigest} from './message-migration.mjs';
import {createPostgresEventRegistrationSnapshotReader,exportLegacyEventRegistrations} from './event-registration-source-export.mjs';
import {createPostgresLegacyProfileSnapshotReader,exportLegacyProfiles} from './legacy-profile-source-export.mjs';
import {exportLegacySchoolCatalog} from './school-catalog-source-export.mjs';
import {createListingYdbImporter} from './listing-ydb-import.mjs';
import {createSchoolCatalogYdbImporter} from './school-catalog-ydb-import.mjs';
import {createPostgresIdeaSnapshotReader,exportLegacyIdeas} from './idea-source-export.mjs';
import {createPostgresSchoolPulseSnapshotReader,exportLegacySchoolPulse} from './school-pulse-source-export.mjs';
import {createPostgresFeedbackSnapshotReader,exportLegacyFeedback,legacyFeedbackReviewDigest} from './feedback-source-export.mjs';
import {createPostgresSchoolRoleRequestSnapshotReader,exportLegacySchoolRoleRequests} from './school-role-request-source-export.mjs';
import {createPostgresSuspensionSnapshotReader,exportLegacySuspensions} from './suspension-source-export.mjs';
import {legacySuspensionAuditDigest} from './suspension-migration.mjs';
import {createPostgresSafetyIncidentReader,exportLegacySafetyIncidents,safetyIncidentReviewDigest} from './safety-incident-source-export.mjs';
import {createPostgresSchoolAdminAuditReader,exportLegacySchoolAdminAudit} from './school-admin-audit-source-export.mjs';
import {encodeAgentEventBackup,decodeAgentEventBackup} from './legacy-agent-event-backup.mjs';
import {createPostgresAgentEventArchiveReader,prepareAgentEventArchive,createYdbAgentEventArchiveWriter} from './legacy-agent-event-archive.mjs';
import {rehearseSyntheticLinkedAccounts} from './synthetic-linked-accounts.mjs';
import {rehearseSyntheticLinkedMigration,backupSyntheticLinkedMigration,decodeSyntheticLinkedBackup,restoreSyntheticLinkedBackup} from './synthetic-linked-rehearsal.mjs';
import {prepareLinkedExportPlan} from './linked-export-plan.mjs';
import {prepareLinkedDispositions,createLinkedDispositionVerifier} from './linked-dispositions.mjs';
import {MIGRATION_SOURCE_CATALOG} from './coordinated-migration-catalog.mjs';

const exportOnly=process.env.FAM_RU_SYNTHETIC_EXPORT_ONLY==='1';
if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1'||(!exportOnly&&process.env.FAM_RU_SYNTHETIC_LINKED_YDB!=='1'))
  throw Error('Disposable PostgreSQL and YDB or explicit export-only mode required');
const base={host:'127.0.0.1',port:55432,user:'postgres',password:'synthetic-local-only'};
const database='synthetic_linked_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({...base,database:'synthetic_famru'});
const admin=new pg.Pool({...base,database,max:4});
const reader=new pg.Pool({...base,database,user:'synthetic_linked_reader',password:'synthetic-linked-only',max:4});
const ydbEndpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT??'grpc://127.0.0.1:2136/local';
if(!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(ydbEndpoint))
  throw Error('Disposable loopback YDB only');
const driver=exportOnly?null:new Driver(ydbEndpoint, {"ydb.sdk.enable_discovery":false});
// Export-only mode uses synthetic host time and never connects to YDB.
let syntheticDbNow=Date.now();
if(driver){
  await driver.ready();
  const clockClient=query(driver);
  const clockStatement=clockClient`SELECT CurrentUtcTimestamp() AS now;`;
  clockStatement.on('error',()=>{});
  syntheticDbNow=new Date((await clockStatement)[0][0].now).getTime();
  if(!Number.isSafeInteger(syntheticDbNow))throw Error('synthetic database clock unavailable');
}
const objects=new Map();
const storage=createServer(async(req,res)=>{
  try{
    const [,bucket,...parts]=new URL(req.url,'http://127.0.0.1').pathname.split('/');
    const key=parts.map(decodeURIComponent).join('/');
    if(bucket!=='fam-synthetic-private'||!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256 ')){
      res.writeHead(403);res.end();return;
    }
    if(req.method==='PUT'){
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      if(req.headers['x-amz-server-side-encryption']!=='AES256'||req.headers['content-type']!=='image/webp'){
        res.writeHead(400);res.end();return;
      }
      if(req.headers['if-none-match']==='*'&&objects.has(key)){res.writeHead(412);res.end();return;}
      const body=Buffer.concat(chunks);objects.set(key,body);
      res.writeHead(200,{etag:`"${createHash('md5').update(body).digest('hex')}"`});res.end();return;
    }
    if(req.method==='GET'&&objects.has(key)){
      const body=objects.get(key);res.writeHead(200,{'content-type':'image/webp','content-length':body.length});res.end(body);return;
    }
    if(req.method==='DELETE'){objects.delete(key);res.writeHead(204);res.end();return;}
    res.writeHead(404);res.end();
  }catch{res.writeHead(500);res.end();}
});
const owner=randomUUID(),visitor=randomUUID(),listing=randomUUID(),favorite=randomUUID(),message=randomUUID();
const event=randomUUID(),registration=randomUUID(),announcement=randomUUID(),poll=randomUUID(),idea=randomUUID();
const feedback=randomUUID();
const roleRequest=randomUUID(),subjects={[owner]:'900000001',[visitor]:'900000002'};
const suspension=randomUUID();
const microTime=ms=>new Date(ms).toISOString().replace(/\.(\d{3})Z$/,(_,fraction)=>'.'+fraction+'000Z');
const suspensionTime=syntheticDbNow-3600000;
const avatarKey=`${owner}/avatar_synthetic.png`;
const ideaImageKey=`${visitor}/idea_${randomUUID()}.png`;
const school='synthetic-'+randomUUID(),issuer='https://synthetic-linked-'+randomUUID()+'.invalid';
let exportedIdeas;
const avatarQueueId=randomUUID(),ideaQueueId=randomUUID();
const queueTime='2026-11-29T13:14:15.123456Z';
const avatarQueue={id:avatarQueueId,user_id:visitor,image_path:`${visitor}/avatar_${visitor}_upload.webp`,
  status:'processing',attempts:2,next_attempt_at:queueTime,locked_until:null,last_reason_code:null,last_reason:null,
  created_at:queueTime,updated_at:queueTime};
const ideaQueue={id:ideaQueueId,idea_id:idea,user_id:visitor,school_id:school,image_path:ideaImageKey,
  status:'processing',attempts:2,next_attempt_at:queueTime,locked_until:null,last_reason_code:null,last_reason:null,
  created_at:queueTime,updated_at:queueTime};

const suspensionSource={id:suspension,school_id:school,target_id:visitor,issued_by:owner,target_role:'student',
  duration_hours:24,reason:'Синтетическое ограничение для проверки',status:'active',
  expires_at:microTime(suspensionTime+86400000),lifted_at:null,lifted_by:null,lift_reason:null,created_at:microTime(suspensionTime)};
const safetyTime=microTime(Date.now()-60000);
const incident={id:randomUUID(),school_id:school,pair_fingerprint:'a'.repeat(64),source_kind:'message',
  category:'targeted_harassment',severity:'medium',created_at:safetyTime,reviewed_at:safetyTime,
  reviewed_by:owner,actor_id:visitor,target_id:owner,source_origin:'synthetic.invalid',evidence_excerpt:null};
const adminAudit=randomUUID();
const agentIdea={id:randomUUID(),title:'Синтетическое предложение',summary:'Синтетическое описание предложения.',
  benefit:null,complexity:'small',risk:'low',evidence_kind:'hypothesis',evidence_summary:null,status:'approved',
  proposed_by:'fam_growth_agent',reviewed_by:owner,reviewed_at:'2026-11-29T14:00:00.654321Z',
  decision_note:'Синтетическое решение',created_at:'2026-11-29T13:14:15.123456Z',
  updated_at:'2026-11-29T14:00:00.654321Z',school_id:school,report_date:'2026-11-29',agent_rule_key:'synthetic_rule'};
const agentReport={school_id:school,report_date:'2026-11-29',generated_at:'2026-11-29T14:00:00.654321Z',
  metrics:{listings:{active:12,new_24h:6},safety:{unreviewed:8,high_unreviewed:6},
    account_requests:{deletion_pending:7,active_suspensions:6},ideas:{awaiting_council:5},agent_proposals:{pending:6}}};
const deletionRequest={id:randomUUID(),school_id:school,requester_id:owner,target_id:visitor,target_role:'student',
  reason_code:'other',reason:'Синтетический запрос для проверки переноса',status:'pending',
  reviewer_id:null,reviewed_at:null,review_note:null,created_at:'2026-11-29T13:14:15.123456Z'};
const stamp='2026-11-29T13:14:15.123456Z',key='synthetic-'+randomUUID();
// Keep pulse rows within their actual YDB TTL during a rehearsal on any date.
const pulseStamp=new Date(Date.now()+86400000).toISOString();
const pulseExpires=new Date(Date.now()+8*86400000).toISOString();
const pulseCloses=new Date(Date.now()+3*86400000).toISOString();
const pulseVote=new Date(Date.now()+86400000+60000).toISOString();
const objectId=randomUUID(),sourceOrigin='https://source.synthetic.invalid';
const profiles=[owner,visitor].map(user_id=>({user_id,school_id:school}));
const listingLinks=[{listing_id:listing,owner_id:owner,school_id:school}];
const sourceMessage={id:message,sender_id:visitor,receiver_id:owner,listing_id:listing,body:'Синтетическое сообщение',is_read:true,created_at:stamp};
const deletedListing=randomUUID(),historicalMessage={id:randomUUID(),sender_id:visitor,receiver_id:owner,
  listing_id:deletedListing,body:'Синтетическая старая переписка',is_read:false,created_at:stamp};
const historicalReview={source_id:historicalMessage.id,source_sha256:legacyMessageReviewDigest(historicalMessage),
  listing_id:deletedListing,school_id:school,decision:'retain_historical_reference'};

try{
  await new Promise((resolve,reject)=>{storage.once('error',reject);storage.listen(0,'127.0.0.1',resolve);});
  const mediaStore=createS3PendingImageStore({FAM_RU_S3_ENDPOINT:`http://127.0.0.1:${storage.address().port}`,
    FAM_RU_S3_BUCKET:'fam-synthetic-private',FAM_RU_S3_ACCESS_KEY_ID:'synthetic-access-key',
    FAM_RU_S3_SECRET_ACCESS_KEY:'synthetic-secret-key',FAM_RU_S3_REGION:'ru-central1'});
  const image=await sharp({create:{width:24,height:16,channels:3,background:'#345678'}}).png().toBuffer();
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
    CREATE TABLE private.content_rate_limits(user_id uuid,kind text,window_started_at timestamptz,submission_count integer,
      PRIMARY KEY(user_id,kind));
    CREATE TABLE public.message_limits(user_id uuid PRIMARY KEY,last_sent_at timestamptz,count_last_minute integer);
    CREATE TABLE public.notification_reads(user_id uuid,notification_key text,read_at timestamptz);
    CREATE TABLE public.feedbacks(id uuid PRIMARY KEY,event_id uuid,user_id uuid,stars integer,text text,created_at timestamptz);
    CREATE TABLE public.fam_safety_incidents(id uuid PRIMARY KEY,school_id text,pair_fingerprint text,source_kind text,
      category text,severity text,created_at timestamptz,reviewed_at timestamptz,reviewed_by uuid,actor_id uuid,
      target_id uuid,source_origin text,evidence_excerpt text);
    CREATE TABLE public.council_admin_audit(id uuid PRIMARY KEY,school_id text,actor_id uuid,target_id uuid,
      action text,details jsonb,created_at timestamptz);
    CREATE TABLE public.account_deletion_requests(id uuid PRIMARY KEY,school_id text,requester_id uuid,target_id uuid,
      target_role text,reason_code text,reason text,status text,reviewer_id uuid,reviewed_at timestamptz,review_note text,created_at timestamptz);
    CREATE TABLE public.account_suspensions(id uuid PRIMARY KEY,school_id text,target_id uuid,issued_by uuid,
      target_role text,duration_hours integer,reason text,status text,expires_at timestamptz,lifted_at timestamptz,
      lifted_by uuid,lift_reason text,created_at timestamptz);
    CREATE TABLE public.school_admin_requests(id uuid PRIMARY KEY,user_id uuid,school_id text,applicant_note text,
      status text,created_at timestamptz,review_started_by uuid,review_started_at timestamptz,reviewed_by uuid,reviewed_at timestamptz);
    CREATE TABLE private.avatar_image_moderation_queue(id uuid PRIMARY KEY,user_id uuid,image_path text,status text,
      attempts integer,next_attempt_at timestamptz,locked_until timestamptz,last_reason_code text,last_reason text,
      created_at timestamptz,updated_at timestamptz);
    CREATE TABLE private.idea_image_moderation_queue(id uuid PRIMARY KEY,idea_id uuid,user_id uuid,school_id text,image_path text,
      status text,attempts integer,next_attempt_at timestamptz,locked_until timestamptz,last_reason_code text,last_reason text,
      created_at timestamptz,updated_at timestamptz);
    CREATE TABLE public.profiles(id uuid PRIMARY KEY,school_id text,role text,first_name text,last_name text,pending_avatar_request_id uuid,
      class_name text,city text,avatar_url text,person_type text,staff_position text,staff_verification_status text);
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
    CREATE TABLE public.event_registrations(id uuid PRIMARY KEY,event_id uuid,user_id uuid,status text,created_at timestamptz);
    CREATE TABLE public.event_occupancy(event_id uuid PRIMARY KEY,taken integer);
    CREATE TABLE public.fam_school_announcements(id uuid PRIMARY KEY,school_id text,author_id uuid,title text,body text,
      kind text,event_starts_at timestamptz,published_at timestamptz,expires_at timestamptz,created_at timestamptz);
    CREATE TABLE public.fam_school_polls(id uuid PRIMARY KEY,school_id text,author_id uuid,question text,options jsonb,
      closes_at timestamptz,created_at timestamptz);
    CREATE TABLE public.fam_school_poll_votes(poll_id uuid,voter_id uuid,choice_index integer,created_at timestamptz,
      PRIMARY KEY(poll_id,voter_id));
    CREATE TABLE public.schools(id text PRIMARY KEY,name text,city text);
    CREATE TABLE public.ideas(id uuid PRIMARY KEY,user_id uuid,school_id text,text text,ai_status text,
      ai_summary text,ai_reason text,admin_status text,created_at timestamptz,image_paths text[]);
    CREATE TABLE private.fam_agent_ideas(id uuid PRIMARY KEY,title text,summary text,benefit text,complexity text,risk text,
      evidence_kind text,evidence_summary text,status text,proposed_by text,reviewed_by uuid,reviewed_at timestamptz,
      decision_note text,created_at timestamptz,updated_at timestamptz,school_id text,report_date date,agent_rule_key text);
    CREATE TABLE private.fam_agent_school_daily_reports(school_id text,report_date date,generated_at timestamptz,
      metrics jsonb,PRIMARY KEY(school_id,report_date));
    CREATE TABLE private.fam_agent_task_events(id bigint PRIMARY KEY,task_id uuid,event_type text,actor text,
      summary text,metadata jsonb,created_at timestamptz);
    CREATE ROLE synthetic_linked_reader LOGIN PASSWORD 'synthetic-linked-only';
    GRANT USAGE ON SCHEMA public,private,auth TO synthetic_linked_reader;
    GRANT SELECT ON ALL TABLES IN SCHEMA public,private,auth TO synthetic_linked_reader;`);
  await admin.query(`INSERT INTO public.listings(id,user_id,title,category,description,price_text,status,created_at,school_id,
    is_event,max_seats,moderation_status,photo_status,image_url) VALUES($1,$2,'Учебник','Учёба','Синтетическое описание','0',
    'active',$3,$4,false,0,'approved','approved',$5)`,[listing,owner,stamp,school,
      `${sourceOrigin}/storage/v1/object/public/listings-images/listing_${owner}_${objectId}.png`]);
  await admin.query('INSERT INTO public.favorites VALUES($1,$2,$3,$4)',[favorite,visitor,listing,stamp]);
  await admin.query('INSERT INTO public.messages VALUES($1,$2,$3,$4,$5,$6,$7)',
    [message,visitor,owner,listing,sourceMessage.body,true,stamp]);
  await admin.query('INSERT INTO public.messages VALUES($1,$2,$3,$4,$5,$6,$7)',
    [historicalMessage.id,visitor,owner,deletedListing,historicalMessage.body,false,stamp]);

  await admin.query('INSERT INTO private.content_rate_limits VALUES($1,$2,$3,$4),($1,$5,$3,$6)',
    [visitor,'listing',microTime(syntheticDbNow-5000),4,'message',6]);
  await admin.query('INSERT INTO public.message_limits VALUES($1,$2,$3)',[visitor,microTime(syntheticDbNow-1000),8]);
  await admin.query('INSERT INTO public.notification_reads VALUES($1,$2,$3)',[visitor,key,stamp]);
  await admin.query('INSERT INTO public.feedbacks VALUES($1,$2,$3,$4,$5,$6)',
    [feedback,listing,visitor,4,'Синтетический отзыв',stamp]);
  await admin.query('INSERT INTO public.fam_safety_incidents VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$8,$10,NULL)',
    [incident.id,school,incident.pair_fingerprint,incident.source_kind,incident.category,incident.severity,safetyTime,owner,visitor,incident.source_origin]);
  await admin.query('INSERT INTO public.council_admin_audit VALUES($1,$2,$3,$4,$5,$6,$7)',
    [adminAudit,school,owner,visitor,'role_revoked',JSON.stringify({previous_role:'council_member'}),safetyTime]);
  const ideaValues=Object.values(agentIdea);
  await admin.query('INSERT INTO private.fam_agent_ideas(id,title,summary,benefit,complexity,risk,evidence_kind,evidence_summary,status,proposed_by,reviewed_by,reviewed_at,decision_note,created_at,updated_at,school_id,report_date,agent_rule_key) VALUES('+ideaValues.map((_,i)=>'$'+(i+1)).join(',')+')',ideaValues);
  await admin.query('INSERT INTO private.fam_agent_school_daily_reports VALUES($1,$2,$3,$4)',
    [school,agentReport.report_date,agentReport.generated_at,JSON.stringify(agentReport.metrics)]);
  await admin.query('INSERT INTO public.account_deletion_requests VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL,NULL,NULL,$9)',
    [deletionRequest.id,school,owner,visitor,'student','other',deletionRequest.reason,'pending',deletionRequest.created_at]);
  await admin.query('INSERT INTO public.account_suspensions VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,NULL,NULL,$10)',
    [suspension,school,visitor,owner,'student',24,suspensionSource.reason,'active',suspensionSource.expires_at,suspensionSource.created_at]);
  await admin.query('INSERT INTO public.school_admin_requests VALUES($1,$2,$3,$4,$5,$6,NULL,NULL,NULL,NULL)',
    [roleRequest,visitor,school,'Участник Ученического совета','pending',stamp]);
  await admin.query(`INSERT INTO public.listings(id,user_id,title,category,description,price_text,status,created_at,school_id,
    is_event,max_seats,event_type,moderation_status,photo_status) VALUES($1,$2,'Встреча','Мероприятия',
    'Синтетическая встреча','0','active',$3,$4,true,0,'request','approved','none')`,[event,owner,stamp,school]);
  await admin.query(`INSERT INTO public.profiles(id,school_id,role,first_name,last_name,class_name,person_type,staff_verification_status)
    VALUES($1,$2,'school_admin','Synthetic','Migration','7А','student','not_required'),
      ($3,$2,'student','Synthetic','Migration','7А','student','not_required')`,[owner,school,visitor]);
  await admin.query('UPDATE public.profiles SET avatar_url=$1 WHERE id=$2',
    [`${sourceOrigin}/storage/v1/object/public/avatars/${avatarKey}`,owner]);
  await admin.query('UPDATE public.profiles SET pending_avatar_request_id=$1 WHERE id=$2',[avatarQueueId,visitor]);
  const insertQueue=async(table,row)=>{
    const values=Object.values(row);
    await admin.query('INSERT INTO private.'+table+' VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
  };
  await insertQueue('avatar_image_moderation_queue',avatarQueue);
  await insertQueue('idea_image_moderation_queue',ideaQueue);
  await admin.query('INSERT INTO auth.users VALUES($1,NULL,NULL,false),($2,NULL,NULL,false)',[owner,visitor]);
  await admin.query('INSERT INTO public.event_registrations VALUES($1,$2,$3,$4,$5)',
    [registration,event,visitor,'pending',stamp]);
  await admin.query('INSERT INTO public.event_occupancy VALUES($1,1)',[event]);
  await admin.query('INSERT INTO public.fam_school_announcements VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [announcement,school,owner,'Школьная новость','Синтетическое объявление школы','news',null,pulseStamp,pulseExpires,pulseStamp]);
  await admin.query('INSERT INTO public.fam_school_polls VALUES($1,$2,$3,$4,$5,$6,$7)',
    [poll,school,owner,'Какой кружок выбрать?',JSON.stringify(['Музыка','Наука']),pulseCloses,pulseStamp]);
  await admin.query('INSERT INTO public.fam_school_poll_votes VALUES($1,$2,$3,$4)',
    [poll,visitor,1,pulseVote]);
  await admin.query('INSERT INTO public.ideas VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [idea,visitor,school,'Синтетическая идея с фотографией','approved','','','new',stamp,[ideaImageKey]]);
  await admin.query('INSERT INTO public.schools VALUES($1,$2,$3)',[school,'Синтетическая школа','Москва']);
  const historicalTask=randomUUID(),eventTime=new Date(Date.now()-86400000).toISOString();
  await admin.query('INSERT INTO private.fam_agent_task_events VALUES($1,$2,$3,$4,$5,$6,$7)',
    ['1',historicalTask,'completed','system','synthetic private summary',JSON.stringify({secret:'synthetic private metadata'}),eventTime]);
  const eventSnapshot=await createPostgresAgentEventArchiveReader(reader).readSnapshot();
  assert.equal(eventSnapshot.ok,true);
  const eventDecisions=eventSnapshot.rows.map(r=>({source_id:r.source_id,source_digest:r.source_digest,decision:'retain_minimized'}));
  const jobs=[
    {tables:['public.listings','private.listing_image_moderation_queue'],async export(pool){
      const result=await exportPublicListings({snapshotReader:createPostgresListingSnapshotReader(pool),profiles,
        sourceOrigin,mediaStore,readSourceObject:async({bucket,key,userId})=>{
          assert.equal(bucket,'listings-images');assert.equal(key,`listing_${owner}_${objectId}.png`);
          assert.equal(userId,owner);return {bytes:image,contentType:'image/png'};
        }});
      // A concurrent source change must not enter the remaining exports.
      await admin.query('UPDATE public.messages SET body=$1 WHERE id=$2',['Изменено после снимка',message]);
      return result;
    }},
    {tables:['public.favorites'],export:pool=>exportLegacyFavorites({
      snapshotReader:createPostgresFavoriteSnapshotReader(pool),profiles:profiles.map(({user_id})=>({user_id})),
      listings:[{listing_id:listing}]})},
    {tables:['public.messages'],export:pool=>exportLegacyMessages({snapshotReader:createPostgresMessageSnapshotReader(pool),
      profiles,listings:listingLinks,reviewManifest:[{source_id:message,source_sha256:legacyMessageReviewDigest(sourceMessage),decision:'approved'},
        {source_id:historicalMessage.id,source_sha256:historicalReview.source_sha256,decision:'approved'}],
      orphanListingReviews:[historicalReview]})},
    {tables:['public.notification_reads'],export:pool=>exportLegacyNotificationReads({
      snapshotReader:createPostgresNotificationReadSnapshotReader(pool)})},
    {tables:['public.event_registrations','public.event_occupancy'],references:['public.listings','public.profiles'],export:pool=>exportLegacyEventRegistrations({
      snapshotReader:createPostgresEventRegistrationSnapshotReader(pool)})},
    {tables:['public.profiles'],export:pool=>exportLegacyProfiles({
      snapshotReader:createPostgresLegacyProfileSnapshotReader(pool),schoolIds:[school],
      avatarMedia:{sourceOrigin,mediaStore,readSourceObject:async ref=>{
        assert.deepEqual(ref,{bucket:'avatars',key:avatarKey,userId:owner});
        return {bytes:image,contentType:'image/png'};
      }}})},
    {tables:['public.fam_school_announcements','public.fam_school_polls','public.fam_school_poll_votes'],references:['public.profiles'],
      export:pool=>exportLegacySchoolPulse({snapshotReader:createPostgresSchoolPulseSnapshotReader(pool)})},
    {tables:['public.ideas'],async export(pool){
      exportedIdeas=await exportLegacyIdeas({snapshotReader:createPostgresIdeaSnapshotReader(pool),
        profiles,mediaStore,readSourceObject:async({bucket,key,userId})=>{
          assert.equal(bucket,'idea-images');assert.equal(key,ideaImageKey);assert.equal(userId,visitor);
          return {bytes:image,contentType:'image/png'};
        }});
      return exportedIdeas;
    }},
    {tables:['public.schools'],export:pool=>exportLegacySchoolCatalog({pool})},
    {tables:['private.fam_agent_task_events'],async export(pool){
      const result=await prepareAgentEventArchive({reader:createPostgresAgentEventArchiveReader(pool),decisions:eventDecisions});
      return result.ok?{...result,source_table:'private.fam_agent_task_events'}:result;
    }},
    {tables:['public.feedbacks'],export:pool=>exportLegacyFeedback({
      snapshotReader:createPostgresFeedbackSnapshotReader(pool),profiles:[owner,visitor].map(user_id=>({user_id})),
      listings:[{id:listing}],reviewManifest:[{source_id:feedback,decision:'approved',
        source_sha256:legacyFeedbackReviewDigest({id:feedback,event_id:listing,user_id:visitor,stars:4,
          text:'Синтетический отзыв',created_at:stamp})}]})},
    {tables:['public.school_admin_requests'],references:['public.profiles'],export:pool=>exportLegacySchoolRoleRequests({
      snapshotReader:createPostgresSchoolRoleRequestSnapshotReader(pool),
      linkedProfiles:[{user_id:visitor,issuer:'https://login.yandex.ru',subject:subjects[visitor],school_id:school}]})},
    {tables:['public.account_suspensions'],export:pool=>exportLegacySuspensions({
      snapshotReader:createPostgresSuspensionSnapshotReader(pool),
      linkedProfiles:[owner,visitor].map(user_id=>({source_user_id:user_id,user_id,issuer:'https://login.yandex.ru',subject:subjects[user_id],school_id:school})),
      snapshotAt:microTime(syntheticDbNow),auditReviewManifest:[{source_id:suspension,source_sha256:legacySuspensionAuditDigest(suspensionSource),
        decision:'retain',reason_code:null,reviewed_by:owner,reviewed_at:microTime(syntheticDbNow)}]})},
    {tables:['public.fam_safety_incidents'],export:pool=>exportLegacySafetyIncidents({
      snapshotReader:createPostgresSafetyIncidentReader(pool),linkedProfiles:[owner,visitor].map(user_id=>({user_id,school_id:school})),
      nowMs:Date.now(),decisions:[{id:incident.id,sha256:safetyIncidentReviewDigest(incident),decision:'retain_minimized'}]})},
    {tables:['public.council_admin_audit'],export:pool=>exportLegacySchoolAdminAudit({
      snapshotReader:createPostgresSchoolAdminAuditReader(pool),linkedProfiles:[owner,visitor].map(user_id=>({user_id,school_id:school}))})},
    {tables:['private.fam_agent_ideas'],export:pool=>exportLegacyAgentIdeas({
      snapshotReader:createPostgresAgentIdeaReader(pool),linkedProfiles:[{user_id:owner,school_id:school}],
      reviewManifest:[{source_id:agentIdea.id,source_sha256:legacyAgentIdeaReviewDigest(agentIdea),decision:'retain',reason_code:null}]})},
    {tables:['private.fam_agent_school_daily_reports'],export:pool=>exportPrivateSchoolAgentReports({
      reader:createPostgresSchoolAgentReportReader(pool),reviewManifest:[{school_id:school,report_date:agentReport.report_date,
        source_digest:legacySchoolAgentReportDigest(agentReport),decision:'retain',reviewed_by:owner,small_group_reviewed:true}]})},
    {tables:['private.avatar_image_moderation_queue'],export:pool=>exportLegacyAvatarQueue({
      snapshotReader:createPostgresAvatarQueueReader(pool),mediaStore,
      readSourceObject:async ref=>{
        assert.deepEqual(ref,{bucket:'avatars-pending',key:avatarQueue.image_path,userId:visitor});
        return {bytes:image,contentType:'image/png'};
      },reviewManifest:[{queue_id:avatarQueue.id,source_sha256:legacyAvatarQueueDigest(avatarQueue),
        decision:'retain',reason_code:null,reviewed_by:owner,reviewed_at:'2026-11-29T14:00:00.000000Z'}]})},
    {tables:['private.idea_image_moderation_queue'],export:pool=>exportLegacyIdeaQueue({
      snapshotReader:createPostgresIdeaQueueReader(pool),ideas:[{id:idea,user_id:visitor,school_id:school,image_paths:[ideaImageKey]}],
      mediaPlan:exportedIdeas?.media,decisions:[{queue_id:ideaQueue.id,source_sha256:legacyIdeaQueueDigest(ideaQueue),
        reviewed_by:owner,reviewed_at:'2026-11-29T14:00:00.000000Z',decision:'requeue'}]})},
    {tables:['public.account_deletion_requests'],export:pool=>exportLegacyAccountDeletionRequests({
      deletionInventoryReader:{readSnapshot:async digest=>({request_snapshot_digest:digest,jobs:[],profiles:[],decisions:[]})},
      snapshotReader:createPostgresAccountDeletionRequestSnapshotReader(pool),
      linkedProfiles:[owner,visitor].map(user_id=>({source_user_id:user_id,user_id,issuer:'https://login.yandex.ru',subject:subjects[user_id],school_id:school})),
      reviewManifest:[{source_id:deletionRequest.id,source_sha256:legacyAccountDeletionRequestReviewDigest(deletionRequest),decision:'approved'}]})},
    {tables:['private.content_rate_limits','public.message_limits'],references:['public.profiles'],export:pool=>exportLegacySubmissionQuotas({
      snapshotReader:createPostgresSubmissionQuotaSnapshotReader(pool),now:syntheticDbNow,
      linkedProfiles:[{source_user_id:visitor,user_id:visitor,issuer:'https://login.yandex.ru',subject:subjects[visitor],school_id:school}]})}
  ];
  const batch=await exportCoordinatedSources({pool:reader,requiredTables:jobs.flatMap(j=>j.tables),jobs});
  assert.equal(batch.ok,true,JSON.stringify(batch));assert.equal(batch.live_import_authorized,false);
  assert.equal(batch.exports[2].mapping.rows.find(row=>row.id===message).body,sourceMessage.body);
  assert.deepEqual(batch.exports[2].mapping.orphan_listing_references,[historicalReview]);
  if(exportOnly){
    const prepared=prepareLinkedExportPlan(batch,{requireCatalogScope:false});
    assert.equal(prepared.ok,true,JSON.stringify(prepared));
    assert.equal(prepared.plans[2].rows.length,2);
    assert.deepEqual(prepared.plans[2].orphan_listing_references,[historicalReview]);
    console.log('POSTGRES_LINKED_EXPORT_PLAN_PASS: synthetic source jobs and historical message plan; YDB not connected');
  }else{
  await driver.ready();
  const client=query(driver);
  const sql=(strings,...values)=>{const s=client(strings,...values);s.on('error',()=>{});return s;};
  sql.begin=client.begin.bind(client);
  const {source_table:archiveSource,...archivePlan}=batch.exports[9],archiveWriter=createYdbAgentEventArchiveWriter(sql);
  assert.equal(archiveSource,'private.fam_agent_task_events');
  assert.equal(JSON.stringify(archivePlan).includes('synthetic private'),false);
  assert.equal((await archiveWriter.importBatch(archivePlan)).inserted,1);
  assert.equal((await archiveWriter.importBatch(archivePlan)).unchanged,1);
  assert.equal(await verifySyntheticAgentArchiveInventory(sql,archivePlan),true);
  // Only a disposable synthetic row is added and removed in this test.
  const archiveRow=archivePlan.rows[0];
  await sql`INSERT INTO fam_legacy_agent_event_archive
    (source_id,task_id,event_type,actor_code,source_digest,created_at)
    VALUES ('999999',${archiveRow.task_id},${archiveRow.event_type},${archiveRow.actor_code},
      ${archiveRow.source_digest},Unwrap(CAST(${toYdbTimestamp(archiveRow.created_at)} AS Timestamp)));`;
  assert.equal(await verifySyntheticAgentArchiveInventory(sql,archivePlan),false);
  await sql`DELETE FROM fam_legacy_agent_event_archive WHERE source_id='999999';`;
  assert.equal(await verifySyntheticAgentArchiveInventory(sql,archivePlan),true);
  const backup=encodeAgentEventBackup(archivePlan);
  assert.equal(backup.ok,true);
  // Only this disposable synthetic record is removed to simulate storage loss.
  await sql`DELETE FROM fam_legacy_agent_event_archive WHERE source_id='1';`;
  const restoredArchive=decodeAgentEventBackup(backup.bytes,backup.sha256);
  assert.equal(restoredArchive.ok,true);
  assert.equal((await archiveWriter.importBatch(restoredArchive.plan)).inserted,1);
  assert.equal((await archiveWriter.importBatch(restoredArchive.plan)).unchanged,1);
  assert.deepEqual((await sql`SELECT task_id,actor_code,source_digest FROM fam_legacy_agent_event_archive WHERE source_id='1';`)[0],
    [{task_id:historicalTask,actor_code:'system',source_digest:eventDecisions[0].source_digest}]);
  assert.equal((await sql`SELECT id FROM fam_agent_tasks WHERE id=${historicalTask};`)[0].length,0);
  const schoolImporter=createSchoolCatalogYdbImporter(sql);
  const schoolImport=await schoolImporter.importBatch(batch.exports[8].mapping);
  assert.equal(schoolImport.ok,true,JSON.stringify(schoolImport));
  assert.equal(schoolImport.inserted,1);
  assert.equal((await schoolImporter.importBatch(batch.exports[8].mapping)).unchanged,1);
  assert.deepEqual((await sql`SELECT name,city FROM fam_schools WHERE id=${school};`)[0],
    [{name:'Синтетическая школа',city:'Москва'}]);
  await rehearseSyntheticLinkedAccounts({sql,pool:reader,exported:batch.exports[5],school,users:[owner,visitor],subjects,approvedRoles:{[owner]:'school_admin'}});
  // Only after verified linking may a copied avatar enter the private review queue.
  const avatarExport=batch.exports[5],avatarImporter=createProfileAvatarYdbImporter(sql,{mediaStore});
  assert.equal(avatarExport.avatar_count,1);
  const avatarImport=await avatarImporter.importBatch(avatarExport);
  assert.equal(avatarImport.ok,true,JSON.stringify(avatarImport));assert.equal(avatarImport.inserted,1);
  assert.equal((await avatarImporter.importBatch(avatarExport)).unchanged,1);
  const avatar=avatarExport.pending_avatar_media[0],avatarBytes=objects.get(avatar.image_key);
  assert.ok(avatarBytes);
  assert.deepEqual((await sql`SELECT user_id,status,image_key FROM fam_avatar_reviews WHERE id=${avatar.review_id};`)[0],
    [{user_id:owner,status:'pending',image_key:avatar.image_key}]);
  assert.deepEqual((await sql`SELECT avatar_url FROM fam_user_profiles WHERE user_id=${owner};`)[0],[{avatar_url:''}]);
  // Corrupt only the in-memory synthetic object and ensure replay refuses it.
  objects.set(avatar.image_key,Buffer.from('synthetic-corruption'));
  assert.equal((await avatarImporter.importBatch(avatarExport)).ok,false);
  objects.set(avatar.image_key,avatarBytes);
  // The privileged owner was linked with a separately signed synthetic approval.
  assert.deepEqual((await sql`SELECT role FROM fam_user_profiles WHERE user_id=${owner};`)[0],[{role:'school_admin'}]);
  assert.deepEqual((await sql`SELECT consumed FROM fam_legacy_migration_authority_receipts WHERE user_id=${owner};`)[0],[{consumed:true}]);
  // The old worker lease is discarded. Only a fresh pending review is restored.
  const queueImport=createAvatarReviewYdbImporter(sql,{mediaStore});
  const queuePlan=batch.exports[17].mapping;
  const queued=await queueImport.importBatch(queuePlan);
  assert.equal(queued.ok,true,JSON.stringify(queued));assert.equal(queued.inserted,1);
  assert.equal((await queueImport.importBatch(queuePlan)).unchanged,1);
  assert.deepEqual((await sql`SELECT user_id,status FROM fam_avatar_reviews WHERE id=${avatarQueueId};`)[0],
    [{user_id:visitor,status:'pending'}]);
  assert.equal(batch.exports[18].mapping.receipts[0].decision,'requeue');
  assert.equal(batch.exports[18].mapping.receipts[0].idea_id,idea);
  // Deliberately reorder exports to prove that source identity, not array
  // position, determines the target step.
  const prepared=prepareLinkedExportPlan({...batch,exports:[...batch.exports].reverse()},{requireCatalogScope:false});
  assert.equal(prepared.ok,true,JSON.stringify(prepared));
  const tampered=batch.exports.map(item=>item.code==='MESSAGE_SOURCE_EXPORTED'
    ? {...item,mapping:{...item.mapping,rows:item.mapping.rows.map(row=>({...row,body:'Изменено после экспорта'}))}} : item);
  assert.equal(prepareLinkedExportPlan({...batch,exports:tampered},{requireCatalogScope:false}).code,'LINKED_EXPORT_EVIDENCE_MISMATCH');
  assert.equal(prepared.plans.length,16);
  assert.ok(prepared.separate_exports.includes('LEGACY_PROFILES_EXPORTED'));
  const plans=prepared.plans,runId='synthetic-linked-'+randomUUID();
  // Changing the caller's plan mid-run must not change the imported snapshot.
  const originalFavorites=plans[1].rows;
  assert.ok(originalFavorites.length>0);
  const interrupted=await rehearseSyntheticLinkedMigration({mediaStore,sql,runId,plans,async beforeImport(step){
    if(step==='listings')plans[1].rows=[];
  },async afterImport(step){
    if(step==='favorites')throw Error('synthetic process interruption before checkpoint');
  }});
  plans[1].rows=originalFavorites;
  assert.equal((await sql`SELECT user_id FROM fam_favorites WHERE user_id=${visitor} AND listing_id=${listing};`)[0].length,1);
  assert.equal(interrupted.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
  const resumedDriver=new Driver(ydbEndpoint, {"ydb.sdk.enable_discovery":false});
  try{
    await resumedDriver.ready();const resumedClient=query(resumedDriver);
    const resumed=(strings,...values)=>{const s=resumedClient(strings,...values);s.on('error',()=>{});return s;};
    resumed.begin=resumedClient.begin.bind(resumedClient);
    const interruptedAgain=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='event_registrations')throw Error('synthetic interruption after occupancy commit');
    }});
    assert.equal(interruptedAgain.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedPulse=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='school_pulse')throw Error('synthetic interruption after school pulse commit');
    }});
    assert.equal(interruptedPulse.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedIdeas=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='ideas')throw Error('synthetic interruption after idea commit');
    }});
    assert.equal(interruptedIdeas.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedFeedback=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='feedback')throw Error('synthetic interruption after feedback commit');
    }});
    assert.equal(interruptedFeedback.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedRoles=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='school_role_requests')throw Error('synthetic interruption after role history commit');
    }});
    assert.equal(interruptedRoles.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedRestrictions=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='suspensions')throw Error('synthetic interruption after restriction commit');
    }});
    assert.equal(interruptedRestrictions.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED',JSON.stringify(interruptedRestrictions));
    const interruptedSafety=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='safety_incidents')throw Error('synthetic interruption after safety commit');
    }});
    assert.equal(interruptedSafety.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedAgent=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='school_agent_reports')throw Error('synthetic interruption after report commit');
    }});
    assert.equal(interruptedAgent.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedDeletion=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='account_deletion_requests')throw Error('synthetic interruption after request commit');
    }});
    assert.equal(interruptedDeletion.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const interruptedQuotas=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans,async afterImport(step){
      if(step==='submission_quotas')throw Error('synthetic interruption after quota commit');
    }});
    assert.equal(interruptedQuotas.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const result=await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans});
    assert.equal(result.ok,true,JSON.stringify(result));
    // This older linked fixture has 16 steps. Exercise the separate catalog
    // disposition journal against YDB with explicit synthetic review receipts.
    const reviewer=owner,digest='a'.repeat(64);
    const decisions=[{ok:true,code:'SCHOOL_ACCOUNT_DISPOSITION_REVIEWED',
      source_table:'public.school_accounts',source_digest:digest,
      receipts:[{source_id:visitor,source_sha256:digest,reviewed_by:reviewer,
        disposition:'exclude',archive_receipt:null}],live_import_authorized:false},
      ...MIGRATION_SOURCE_CATALOG.filter(row=>row.state==='restart').map(row=>({
        ok:true,code:'RESTART_DISPOSITION_REVIEWED',source_table:row.table,source_digest:digest,
        row_count:1,disposition:'rebuild_without_replay',reviewed_by:reviewer,live_import_authorized:false}))];
    const evidence=decisions.map(row=>({tables:[row.source_table],digest:row.source_digest,
      payload_digest:createHash('sha256').update(JSON.stringify(row)).digest('hex')}));
    const dispositionPlan=prepareLinkedDispositions(decisions,evidence);
    const journal=createLinkedDispositionVerifier(resumed,{runId:'synthetic-linked-journal-'+randomUUID()});
    assert.equal((await journal.importBatch(dispositionPlan)).inserted,dispositionPlan.rows.length);
    assert.equal((await journal.importBatch(dispositionPlan)).unchanged,dispositionPlan.rows.length);
    const dispositionTable='public.school_accounts';
    const journalRunId='synthetic-linked-journal-'+randomUUID();
    const isolatedJournal=createLinkedDispositionVerifier(resumed,{runId:journalRunId});
    assert.equal((await isolatedJournal.importBatch(dispositionPlan)).ok,true);
    const disposition=(await sql`SELECT decision_digest FROM fam_linked_rehearsal_dispositions
      WHERE run_id=${journalRunId} AND source_table=${dispositionTable};`)[0];
    assert.equal(disposition.length,1);
    await sql`UPDATE fam_linked_rehearsal_dispositions SET decision_digest=${'f'.repeat(64)}
      WHERE run_id=${journalRunId} AND source_table=${dispositionTable};`;
    assert.equal((await isolatedJournal.importBatch(dispositionPlan)).code,'LINKED_DISPOSITION_TARGET_CONFLICT');
    await sql`UPDATE fam_linked_rehearsal_dispositions SET decision_digest=${disposition[0].decision_digest}
      WHERE run_id=${journalRunId} AND source_table=${dispositionTable};`;
    assert.equal((await isolatedJournal.importBatch(dispositionPlan)).ok,true);

    // Both database links may remain intact while the private bytes are lost.
    for(const key of [plans[0].listing_media[0].image_key,plans[6].media.image_integrity[0].object_key]){
      const original=await mediaStore.get(key);
      assert.ok(original);
      objects.set(key,Buffer.from('synthetic-corruption'));
      assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,
        'LINKED_COMMITTED_TARGET_MISMATCH');
      objects.set(key,original);
    }
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).ok,true);
    const backup=await backupSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans});
    assert.equal(backup.ok,true,JSON.stringify(backup));
    // The ephemeral key is retained separately from the encrypted backup.
    const backupKey=randomBytes(32);
    const sealed=sealSyntheticBackup(backup.bytes,backupKey);
    assert.equal(sealed.ok,true);
    assert.equal(openSyntheticBackup(sealed.bytes,randomBytes(32)).code,'SYNTHETIC_ENVELOPE_AUTHENTICATION_FAILED');
    const damagedEnvelope=Buffer.from(sealed.bytes);
    damagedEnvelope[damagedEnvelope.length-1]^=1;
    assert.equal(openSyntheticBackup(damagedEnvelope,backupKey).ok,false);
    const opened=openSyntheticBackup(sealed.bytes,backupKey);
    assert.equal(opened.ok,true);
    assert.deepEqual(opened.bytes,backup.bytes);

    assert.equal(decodeSyntheticLinkedBackup(backup.bytes,'0'.repeat(64)).code,'LINKED_BACKUP_DIGEST_MISMATCH');
    const restored=decodeSyntheticLinkedBackup(backup.bytes,backup.sha256);
    assert.equal(restored.ok,true,JSON.stringify(restored));
    assert.deepEqual(restored.plans,plans);
    const mediaInput={recordBytes:backup.bytes,recordSha256:backup.sha256,
      profileExport:avatarExport,avatarQueue:batch.exports[17].mapping};
    const {readObject,putIfAbsent}=createSyntheticLinkedMediaAccess(mediaInput,mediaStore);
    const mediaBackup=await backupSyntheticLinkedMedia(mediaInput,{readObject});
    assert.equal(mediaBackup.ok,true,JSON.stringify(mediaBackup));
    const sealedMedia=sealSyntheticBackup(mediaBackup.bytes,backupKey,'media');
    assert.equal(sealedMedia.ok,true);
    assert.equal(openSyntheticBackup(sealedMedia.bytes,backupKey,'records').ok,false);
    const openedMedia=openSyntheticBackup(sealedMedia.bytes,backupKey,'media');
    assert.equal(openedMedia.ok,true);
    assert.deepEqual(openedMedia.bytes,mediaBackup.bytes);
    const decodedMedia=decodeSyntheticLinkedMedia(mediaBackup.bytes,mediaBackup.sha256,mediaInput);
    assert.equal(decodedMedia.ok,true);assert.equal(decodedMedia.objects.length,4);
    assert.equal(decodeSyntheticLinkedMedia(mediaBackup.bytes,'0'.repeat(64),mediaInput).code,'LINKED_MEDIA_BACKUP_DIGEST_MISMATCH');
    const [first,second]=decodedMedia.objects;
    // Only the disposable in-memory synthetic bucket is modified here.
    objects.delete(first.key);objects.set(second.key,Buffer.from('synthetic-corruption'));
      assert.equal((await restoreSyntheticLinkedMedia(openedMedia.bytes,mediaBackup.sha256,mediaInput,{readObject,putIfAbsent})).code,
        'LINKED_MEDIA_RESTORE_CONFLICT');
      assert.equal(objects.has(first.key),false,'conflicts must be detected before any writes');
      for(const item of decodedMedia.objects)objects.delete(item.key);
      let writes=0;
      const interrupted=await restoreSyntheticLinkedMedia(openedMedia.bytes,mediaBackup.sha256,mediaInput,{
        readObject,async putIfAbsent(key,bytes){
          if(writes===1)throw Error('synthetic storage interruption');
          const created=await putIfAbsent(key,bytes);if(created)writes++;return created;
        }});
      assert.equal(interrupted.code,'LINKED_MEDIA_RESTORE_FAILED');
      assert.equal(interrupted.created,1);
      const restoredMedia=await restoreSyntheticLinkedMedia(openedMedia.bytes,mediaBackup.sha256,mediaInput,{readObject,putIfAbsent});
      assert.equal(restoredMedia.ok,true,JSON.stringify(restoredMedia));assert.equal(restoredMedia.created,3);
      assert.equal((await restoreSyntheticLinkedMedia(openedMedia.bytes,mediaBackup.sha256,mediaInput,{readObject,putIfAbsent})).created,0);
      console.log('SYNTHETIC_LINKED_MEDIA_RESTORE_PASS: listing, idea and both avatar objects; conflict and replay checked');
    const changed=structuredClone(plans);changed[2].rows[0].body='Изменённый текст';
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans:changed})).code,'LINKED_MANIFEST_MISMATCH');
    await resumed`UPDATE fam_event_occupancy SET taken=Unwrap(CAST(2 AS Uint32)) WHERE event_id=${event};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_event_occupancy SET taken=Unwrap(CAST(1 AS Uint32)) WHERE event_id=${event};`;
    // A completed listing must not silently recreate missing linked media on replay.
    const mediaKey=plans[0].listing_media[0].image_key;
    await resumed`DELETE FROM fam_pending_media WHERE object_key=${mediaKey};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    assert.equal((await resumed`SELECT object_key FROM fam_pending_media WHERE object_key=${mediaKey};`)[0].length,0);
    // Explicit synthetic repair for the remaining independent corruption checks.
    assert.equal((await createListingYdbImporter(resumed).importBatch(plans[0])).ok,true);
    await resumed`UPDATE fam_feedbacks SET stars=3 WHERE id=${feedback};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_feedbacks SET stars=4 WHERE id=${feedback};`;
    const roleEvent=plans[8].history[0];
    await resumed`UPDATE fam_school_role_request_audit SET action='rejected' WHERE event_id=${roleEvent.event_id};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_school_role_request_audit SET action=${roleEvent.action} WHERE event_id=${roleEvent.event_id};`;
    await resumed`DELETE FROM fam_account_suspension_open WHERE target_id=${visitor};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISSING');
    assert.equal((await resumed`SELECT target_id FROM fam_account_suspension_open WHERE target_id=${visitor};`)[0].length,0);
    // Explicit synthetic repair, after the fail-closed check.
    const {createSuspensionYdbImporter}=await import('./suspension-ydb-import.mjs');
    assert.equal((await createSuspensionYdbImporter(resumed).importBatch(plans[9])).ok,true);
    await resumed`UPDATE fam_safety_incidents SET evidence_excerpt=CAST('' AS Utf8?)
      WHERE school_id=${school} AND pair_fingerprint=${incident.pair_fingerprint}
        AND source_kind=${incident.source_kind} AND category=${incident.category} AND incident_id=${incident.id};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_safety_incidents SET evidence_excerpt=CAST(NULL AS Utf8?)
      WHERE school_id=${school} AND pair_fingerprint=${incident.pair_fingerprint}
        AND source_kind=${incident.source_kind} AND category=${incident.category} AND incident_id=${incident.id};`;
    await resumed`UPDATE fam_school_admin_audit SET previous_role='student' WHERE event_id=${adminAudit};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_school_admin_audit SET previous_role='council_member' WHERE event_id=${adminAudit};`;
    await resumed`UPDATE fam_submission_quotas SET submission_count=Unwrap(CAST(1 AS Uint32))
      WHERE user_id=${visitor} AND action='message';`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_submission_quotas SET submission_count=Unwrap(CAST(8 AS Uint32))
      WHERE user_id=${visitor} AND action='message';`;
    await resumed`UPDATE fam_agent_school_daily_reports SET summary='synthetic corruption' WHERE school_id=${school} AND report_date=${agentReport.report_date};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
    await resumed`UPDATE fam_agent_school_daily_reports SET summary=${plans[13].reports[0].summary} WHERE school_id=${school} AND report_date=${agentReport.report_date};`;
    await resumed`DELETE FROM fam_account_deletion_open WHERE target_id=${visitor};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISSING');
    assert.equal((await resumed`SELECT target_id FROM fam_account_deletion_open WHERE target_id=${visitor};`)[0].length,0);
    // Explicit synthetic repair after verifying replay cannot recreate the lock.
    const {createAccountDeletionRequestYdbImporter}=await import('./account-deletion-request-ydb-import.mjs');
    assert.equal((await createAccountDeletionRequestYdbImporter(resumed).importBatch(plans[14])).ok,true);
    // Delete only this run's synthetic favorite to model target corruption.
    await resumed`DELETE FROM fam_favorites WHERE user_id=${visitor} AND listing_id=${listing};`;
    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_COMMITTED_TARGET_MISSING');
    assert.equal((await backupSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).code,'LINKED_BACKUP_TARGET_UNVERIFIED');
    // Restore only the missing synthetic record through the normal guarded import.
    const recoveryRun='synthetic-linked-'+randomUUID();
    assert.equal((await restoreSyntheticLinkedBackup({mediaStore,sql:resumed,runId:recoveryRun,bytes:backup.bytes,sha256:'0'.repeat(64)})).code,
      'LINKED_BACKUP_DIGEST_MISMATCH');
    assert.equal((await resumed`SELECT user_id FROM fam_favorites WHERE user_id=${visitor} AND listing_id=${listing};`)[0].length,0);
    const interruptedRestore=await restoreSyntheticLinkedBackup({mediaStore,sql:resumed,runId:recoveryRun,bytes:opened.bytes,sha256:backup.sha256,
      async afterImport(step){if(step==='favorites')throw Error('synthetic restore interrupted');}});
    assert.equal(interruptedRestore.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
    const recovered=await restoreSyntheticLinkedBackup({mediaStore,sql:resumed,runId:recoveryRun,bytes:opened.bytes,sha256:backup.sha256});
    assert.equal(recovered.ok,true,JSON.stringify(recovered));
    assert.equal((await restoreSyntheticLinkedBackup({mediaStore,sql:resumed,runId:recoveryRun,bytes:backup.bytes,sha256:backup.sha256})).ok,true);
    assert.deepEqual((await resumed`SELECT listing_id,body FROM fam_messages WHERE id=${historicalMessage.id};`)[0],
      [{listing_id:deletedListing,body:historicalMessage.body}]);
    assert.equal((await resumed`SELECT id FROM fam_listings WHERE id=${deletedListing};`)[0].length,0,
      'restoration must not recreate a deleted listing');

    assert.equal((await rehearseSyntheticLinkedMigration({mediaStore,sql:resumed,runId,plans})).ok,true);
  }finally{await resumedDriver.close();}
  assert.deepEqual((await sql`SELECT action,submission_count FROM fam_submission_quotas WHERE user_id=${visitor} ORDER BY action;`)[0]
    .map(row=>({action:row.action,count:Number(row.submission_count)})),[{action:'listing',count:4},{action:'message',count:8}]);
  assert.deepEqual((await sql`SELECT status,reviewed_by FROM fam_agent_ideas WHERE id=${agentIdea.id};`)[0],
    [{status:'approved',reviewed_by:owner}]);
  assert.equal((await sql`SELECT id FROM fam_agent_tasks WHERE id=${agentIdea.id};`)[0].length,0);
  assert.deepEqual((await sql`SELECT summary FROM fam_agent_school_daily_reports WHERE school_id=${school} AND report_date=${agentReport.report_date};`)[0],
    [{summary:plans[13].reports[0].summary}]);
  assert.deepEqual((await sql`SELECT requester_id,target_id,status FROM fam_account_deletion_requests WHERE request_id=${deletionRequest.id};`)[0],
    [{requester_id:owner,target_id:visitor,status:'pending'}]);
  assert.deepEqual((await sql`SELECT request_id FROM fam_account_deletion_open WHERE target_id=${visitor};`)[0],[{request_id:deletionRequest.id}]);
  assert.deepEqual((await sql`SELECT role FROM fam_user_profiles WHERE user_id=${visitor};`)[0],[{role:'student'}]);
  const stored=(await sql`SELECT body,created_at=CAST(${stamp} AS Timestamp) AS exact_time FROM fam_messages WHERE id=${message};`)[0];
  assert.deepEqual(stored,[{body:sourceMessage.body,exact_time:true}]);
  assert.deepEqual((await sql`SELECT event_id,user_id,stars,text,created_at=CAST(${stamp} AS Timestamp) AS exact_time
    FROM fam_feedbacks WHERE id=${feedback};`)[0],
    [{event_id:listing,user_id:visitor,stars:4,text:'Синтетический отзыв',exact_time:true}]);
  assert.deepEqual((await sql`SELECT request_id,requested_role,status FROM fam_school_role_requests
    WHERE issuer='https://login.yandex.ru' AND subject=${subjects[visitor]};`)[0],
    [{request_id:roleRequest,requested_role:'council_member',status:'pending'}]);
  assert.deepEqual((await sql`SELECT role FROM fam_user_profiles WHERE user_id=${visitor};`)[0],
    [{role:'student'}], 'importing a role request must not grant the requested role');
  assert.deepEqual((await sql`SELECT action,actor_id FROM fam_school_role_request_audit WHERE request_id=${roleRequest};`)[0],
    [{action:'submitted',actor_id:visitor}]);
  assert.deepEqual((await sql`SELECT actor_id,target_id,evidence_excerpt FROM fam_safety_incidents
    WHERE school_id=${school} AND incident_id=${incident.id};`)[0],[{actor_id:visitor,target_id:owner,evidence_excerpt:null}]);
  assert.deepEqual((await sql`SELECT action,previous_role FROM fam_school_admin_audit WHERE event_id=${adminAudit};`)[0],
    [{action:'role_revoked',previous_role:'council_member'}]);
  assert.deepEqual((await sql`SELECT suspension_id FROM fam_account_suspension_open WHERE target_id=${visitor};`)[0],[{suspension_id:suspension}]);
  assert.deepEqual((await sql`SELECT action,actor_id FROM fam_account_suspension_audit WHERE suspension_id=${suspension};`)[0],
    [{action:'issued',actor_id:owner}]);
  const media=plans[0].listing_media[0],storedImage=objects.get(media.image_key);
  assert.ok(storedImage);
  assert.equal(createHash('sha256').update(image).digest('hex'),media.source_sha256);
  assert.equal(createHash('sha256').update(storedImage).digest('hex'),media.target_sha256);
  assert.equal((await sharp(storedImage).metadata()).format,'webp');
  assert.deepEqual((await sql`SELECT image_key,status,photo_status FROM fam_listings WHERE id=${listing};`)[0],
    [{image_key:media.image_key,status:'hidden',photo_status:'pending'}]);
  assert.deepEqual((await sql`SELECT user_id,status FROM fam_pending_media WHERE object_key=${media.image_key};`)[0],
    [{user_id:owner,status:'linked'}]);
  assert.deepEqual((await sql`SELECT user_id,status,legacy_source_id FROM fam_event_registrations WHERE event_id=${event};`)[0],
    [{user_id:visitor,status:'pending',legacy_source_id:registration}]);
  const occupancy=(await sql`SELECT taken FROM fam_event_occupancy WHERE event_id=${event};`)[0];
  assert.equal(occupancy.length,1);assert.equal(Number(occupancy[0].taken),1);
  assert.deepEqual((await sql`SELECT school_id,author_id,title FROM fam_school_announcements WHERE announcement_id=${announcement};`)[0],
    [{school_id:school,author_id:owner,title:'Школьная новость'}]);
  assert.deepEqual((await sql`SELECT school_id,voter_id,choice_index FROM fam_school_poll_votes WHERE poll_id=${poll} AND voter_id=${visitor};`)[0],
    [{school_id:school,voter_id:visitor,choice_index:1}]);
  assert.deepEqual((await sql`SELECT user_id,image_status,ai_status FROM fam_ideas WHERE id=${idea};`)[0],
    [{user_id:visitor,image_status:'pending',ai_status:'pending'}]);
  const ideaMedia=plans[6].media.image_integrity[0],ideaBytes=objects.get(ideaMedia.object_key);
  assert.ok(ideaBytes);
  assert.equal(createHash('sha256').update(image).digest('hex'),ideaMedia.source_sha256);
  assert.equal(createHash('sha256').update(ideaBytes).digest('hex'),ideaMedia.target_sha256);
  console.log('POSTGRES_YDB_LINKED_MIGRATION_PASS: shared snapshot, private photo, message, event registration, occupancy, school announcements, polls, votes, ideas, private idea media, feedback, role request history without privilege grants, active restrictions and audit, minimized safety incidents and school audit, minimized agent history, backup restore and replay');
}
}finally{
  await Promise.allSettled([reader.end(),admin.end(),control.end(),driver?.close()]);
  if(storage.listening)await new Promise(resolve=>storage.close(resolve));
}
