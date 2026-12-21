import {sealSyntheticCatalogBundle,decodeSyntheticCatalogBundle,restoreSyntheticCatalogBundle} from './synthetic-catalog-backup-bundle.mjs';
import assert from 'node:assert/strict';
import {toYdbTimestamp} from './notification-read-ydb-import.mjs';
import {readFileSync} from 'node:fs';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import sharp from 'sharp';
import {createPendingImageStore} from '../app/backend/media/pending-images.mjs';
import {exportLegacyMigrationSources} from './legacy-source-adapters.mjs';
import {createPostgresLegacyEventImageInventoryReader,migrateLegacyEventImageInventory} from './legacy-event-image-inventory.mjs';
import {prepareLinkedExportPlan} from './linked-export-plan.mjs';
import {rehearseSyntheticCatalogMigration,rehearseAtomicSyntheticCatalogMigration,rehearseAndRollbackAtomicSyntheticCatalogMigration,backupSyntheticCatalogMigration,restoreSyntheticCatalogBackup,sealSyntheticCatalogBackup,openSyntheticCatalogBackup} from './synthetic-catalog-rehearsal.mjs';
import {rehearseSyntheticLinkedMigration} from './synthetic-linked-rehearsal.mjs';
import {makeSyntheticSecurityReview,makeSyntheticRestartVerification} from './synthetic-security-review-fixture.mjs';
import {inspectSourceSecurityMetadata,verifySourceSecurityReview} from './source-security-metadata.mjs';
import {MIGRATION_SOURCE_CATALOG} from './coordinated-migration-catalog.mjs';
import {legacyMessageReviewDigest} from './message-migration.mjs';
import {createPostgresAvatarQueueReader} from './avatar-queue-source-export.mjs';
import {legacyAvatarQueueDigest} from './avatar-review-migration.mjs';
import {createPostgresIdeaSnapshotReader,exportLegacyIdeas} from './idea-source-export.mjs';
import {legacyIdeaQueueDigest} from './idea-queue-reconciliation.mjs';
import {legacyEventRowDigest} from './legacy-event-migration.mjs';
import {stageLegacyEventMedia} from './legacy-event-media-staging.mjs';
import {createPostgresSchoolAccountReader} from './school-accounts-disposition.mjs';
import {createPostgresLegacyProfileSnapshotReader} from './legacy-profile-source-export.mjs';
import {createSyntheticRestrictedArchive} from './synthetic-restricted-archive.mjs';
import {createPostgresRestartSourceReader} from './restart-source-disposition.mjs';
import {createPostgresAgentEventArchiveReader} from './legacy-agent-event-archive.mjs';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {createSchoolCatalogYdbImporter} from './school-catalog-ydb-import.mjs';
import {createListingYdbImporter} from './listing-ydb-import.mjs';
import {createFavoriteYdbImporter} from './favorite-ydb-import.mjs';
import {createMessageYdbImporter} from './message-ydb-import.mjs';
import {createNotificationReadYdbImporter} from './notification-read-ydb-import.mjs';
import {createIdeaYdbImporter} from './idea-ydb-import.mjs';
import {createSubmissionQuotaYdbImporter} from './submission-quota-ydb-import.mjs';
import {createFeedbackYdbImporter} from './feedback-ydb-import.mjs';
import {legacyFeedbackReviewDigest} from './feedback-source-export.mjs';
import {safetyIncidentReviewDigest} from './safety-incident-source-export.mjs';
import {createSafetyIncidentYdbImporter} from './safety-incident-ydb-import.mjs';
import {rehearseSyntheticLinkedAccounts,createSyntheticRecoveryLinker} from './synthetic-linked-accounts.mjs';
import {readSyntheticLinkedIdentities,sealSyntheticLinkedIdentities,openSyntheticLinkedIdentities,compareSyntheticLinkedIdentities} from './synthetic-linked-identity-backup.mjs';
import {backupSyntheticLinkedMedia,decodeSyntheticLinkedMedia,restoreSyntheticLinkedMedia} from './synthetic-linked-media-backup.mjs';


if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,user:'postgres',password:'synthetic-local-only'};
const database='synthetic_complete_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({...base,database:'synthetic_famru'});
const pool=new pg.Pool({...base,database,max:5});
const baseline=JSON.parse(readFileSync(new URL('./source-schema-baseline-2026-12-03.json',import.meta.url)));
const ident=s=>{if(!/^[a-z][a-z0-9_]*$/.test(s))throw Error('invalid fixture identifier');return '"'+s+'"';};
const relation=s=>s.split('.').map(ident).join('.');
const types=new Set(['uuid','text','timestamp with time zone','boolean','integer','date','time without time zone','ARRAY','jsonb','smallint','bigint']);
try{
  await control.query('CREATE DATABASE '+ident(database));
  await pool.query('CREATE SCHEMA private; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY, deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean);');
  for(const [name,table] of Object.entries(baseline)){
    const columns=Object.entries(table.columns).map(([field,type])=>{
      if(!types.has(type))throw Error('invalid fixture type');
      return ident(field)+' '+(type==='ARRAY'?'text[]':type);
    });
    columns.push('PRIMARY KEY ('+table.primary_key.map(ident).join(',')+')');
    await pool.query('CREATE TABLE '+relation(name)+' ('+columns.join(',')+');');
    if(table.rls)await pool.query('ALTER TABLE '+relation(name)+' ENABLE ROW LEVEL SECURITY');
  }
  for(const [name,table] of Object.entries(baseline))for(const [field,target,column] of table.foreign_keys)
    await pool.query('ALTER TABLE '+relation(name)+' ADD FOREIGN KEY ('+ident(field)+') REFERENCES '+relation(target)+' ('+ident(column)+')');
  // Real catalog objects exercise every metadata category in this disposable source.
  await pool.query(`ALTER TABLE public.schools ADD CONSTRAINT synthetic_name_check CHECK (length(name)>0);
    CREATE POLICY synthetic_school_policy ON public.schools FOR SELECT USING (true);
    CREATE FUNCTION public.synthetic_school_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER synthetic_school_trigger BEFORE INSERT ON public.schools
      FOR EACH ROW EXECUTE FUNCTION public.synthetic_school_trigger();
    CREATE INDEX synthetic_school_name ON public.schools(name);
    CREATE FUNCTION auth.synthetic_auth_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER synthetic_auth_trigger BEFORE INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION auth.synthetic_auth_trigger();
    CREATE POLICY synthetic_auth_policy ON auth.users FOR SELECT USING (true);
    GRANT SELECT ON public.schools TO PUBLIC; GRANT UPDATE(name) ON public.schools TO PUBLIC;`);
  await pool.query("INSERT INTO public.schools(id,name,city) VALUES ('synthetic-school','Синтетическая школа',NULL)");
  const owner=randomUUID(),visitor=randomUUID(),reviewer=randomUUID(),listing=randomUUID(),message=randomUUID(),idea=randomUUID();
  const ideaImageKey=`${visitor}/idea_${randomUUID()}.png`;
  const avatarKey=owner+'/synthetic.png',sourceOrigin='https://source.synthetic.invalid';
  const image=await sharp({create:{width:24,height:16,channels:3,background:'#345678'}}).png().toBuffer();
  await pool.query(`CREATE SCHEMA storage;
    CREATE TABLE storage.buckets(id text PRIMARY KEY);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY,bucket_id text,name text,metadata jsonb,version text,archived_at timestamptz);
    INSERT INTO storage.buckets VALUES ('event-images');`);
  const archivedKey=owner+'/unreferenced/photo.png';
  await pool.query('INSERT INTO storage.objects VALUES($1,$2,$3,$4,$5,NULL)',
    [randomUUID(),'event-images',archivedKey,JSON.stringify({size:image.length,mimetype:'image/png'}),'synthetic-version']);
  const archiveInventory=createPostgresLegacyEventImageInventoryReader(pool);
  let archiveWrite;
  const archiveResult=await migrateLegacyEventImageInventory({inventoryReader:archiveInventory,targetProfileIds:new Set([owner]),
    readSourceObject:async ref=>{assert.equal(ref.key,archivedKey);return {bytes:image,contentType:'image/png'};},
    putArchivedEventImage:async entry=>{archiveWrite=entry;return {target_key:entry.target_key,owner_id:entry.owner_id,
      sha256:entry.sha256,created:true};}});
  assert.equal(archiveResult.ok,true,JSON.stringify(archiveResult));
  assert.deepEqual(archiveWrite.bytes,image);
  const objects=new Map();
  const imageWriter=createPendingImageStore({sharp,bucket:'synthetic-private',async putObject({Key,Body}){
    if(objects.has(Key)){
      assert.deepEqual(objects.get(Key),Body);
      return {created:false};
    }
    objects.set(Key,Buffer.from(Body));return {created:true};
  }});
  const mediaStore={...imageWriter,async get(key){return objects.has(key)?Buffer.from(objects.get(key)):null;},
    async delete(key){objects.delete(key);}};
  const stamp='2026-11-29T13:14:15.123456Z',school='synthetic-school';
  const dailyMetrics={listings:{active:12,new_24h:2},safety:{unreviewed:3,high_unreviewed:1},
    account_requests:{deletion_pending:1,active_suspensions:2},ideas:{pending:4,approved:5,rejected:6},
    tasks:{queued:7,completed_24h:8,blocked_24h:9,failed_24h:10}};
  await pool.query('INSERT INTO private.fam_agent_daily_reports(report_date,generated_at,metrics,summary) VALUES($1,$2,$3,$4)',
    ['2099-12-17',stamp,JSON.stringify(dailyMetrics),'Synthetic private source text']);
  const task=randomUUID();
  await pool.query('INSERT INTO private.fam_agent_tasks(id) VALUES($1)',[task]);
  await pool.query('INSERT INTO private.fam_agent_task_events(id,task_id,event_type,actor,summary,metadata,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
    ['7777777',task,'completed','system','Synthetic private event text',{},new Date(Date.now()-60000)]);
  await pool.query('INSERT INTO auth.users(id,is_anonymous) VALUES($1,false),($2,false),($3,false)',[owner,visitor,reviewer]);
  await pool.query(`INSERT INTO public.profiles(id,school_id,role,first_name,last_name,class_name,person_type,staff_verification_status)
    VALUES($1,$2,'student','Synthetic','Owner','7А','student','not_required'),
          ($3,$2,'student','Synthetic','Visitor','7А','student','not_required'),
          ($4,$2,'school_admin','Synthetic','Reviewer','7А','student','not_required')`,[owner,school,visitor,reviewer]);
  await pool.query('UPDATE public.profiles SET avatar_url=$1 WHERE id=$2',
    [sourceOrigin+'/storage/v1/object/public/avatars/'+avatarKey,owner]);
  await pool.query(`INSERT INTO public.listings(id,user_id,title,category,description,price_text,status,created_at,
    school_id,is_event,max_seats,moderation_status,photo_status)
    VALUES($1,$2,'Учебник','Учёба','Синтетическое описание','0','active',$3,$4,false,0,'approved','none')`,
    [listing,owner,stamp,school]);
  await pool.query('INSERT INTO public.favorites(id,user_id,listing_id,created_at) VALUES($1,$2,$3,$4)',
    [randomUUID(),visitor,listing,stamp]);
  const sourceMessage={id:message,sender_id:visitor,receiver_id:owner,listing_id:listing,
    body:'Синтетическое сообщение',is_read:true,created_at:stamp};
  await pool.query('INSERT INTO public.messages(id,sender_id,receiver_id,listing_id,body,is_read,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [message,visitor,owner,listing,sourceMessage.body,true,stamp]);
  await pool.query('INSERT INTO public.notification_reads(user_id,notification_key,read_at) VALUES($1,$2,$3)',
    [visitor,'synthetic-notification',stamp]);
  await pool.query(`INSERT INTO public.ideas(id,user_id,school_id,text,ai_status,ai_summary,ai_reason,admin_status,created_at,image_paths)
    VALUES($1,$2,$3,'Синтетическая идея','approved','','','new',$4,$5)`,[idea,visitor,school,stamp,[ideaImageKey]]);
  const feedback={id:randomUUID(),event_id:listing,user_id:visitor,stars:5,text:'Синтетический отзыв',created_at:stamp};
  await pool.query('INSERT INTO public.feedbacks(id,event_id,user_id,stars,text,created_at) VALUES($1,$2,$3,$4,$5,$6)',
    [feedback.id,listing,visitor,feedback.stars,feedback.text,stamp]);
  const incident={id:randomUUID(),school_id:school,pair_fingerprint:'a'.repeat(64),source_kind:'message',
    category:'targeted_harassment',severity:'medium',created_at:stamp,reviewed_at:stamp,
    reviewed_by:owner,actor_id:visitor,target_id:owner,source_origin:'synthetic.invalid',evidence_excerpt:null};
  await pool.query(`INSERT INTO public.fam_safety_incidents(id,school_id,pair_fingerprint,source_kind,category,severity,
    created_at,reviewed_at,reviewed_by,actor_id,target_id,source_origin,evidence_excerpt)
    VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$8,$10,NULL)`,
    [incident.id,school,incident.pair_fingerprint,incident.source_kind,incident.category,incident.severity,stamp,
      owner,visitor,incident.source_origin]);
  const quotaNow=Date.now();
  const quotaStamp=new Date(quotaNow-5000).toISOString().replace(/(\d{3})Z$/,(_,ms)=>ms+'456Z');
  const messageStamp=new Date(quotaNow-1000).toISOString().replace(/(\d{3})Z$/,(_,ms)=>ms+'789Z');
  await pool.query('INSERT INTO private.content_rate_limits(user_id,kind,window_started_at,submission_count) VALUES($1,$2,$3,$4),($1,$5,$3,$6)',
    [visitor,'listing',quotaStamp,6,'message',9]);
  await pool.query('INSERT INTO public.message_limits(user_id,last_sent_at,count_last_minute) VALUES($1,$2,$3)',
    [visitor,messageStamp,8]);
  const profiles=[owner,visitor].map(user_id=>({user_id,school_id:school}));
  // Empty tables still require explicit review for sources whose normal
  // nonempty path requires review. This fixture has no personal information.
  const context={};
  const set=(name,values)=>{context[name+'-source-export.mjs']=values;};
  set('account-deletion-request',{linkedProfiles:[],reviewManifest:[]});
  set('agent-idea',{linkedProfiles:[],reviewManifest:[]});
  set('event-registration',{});
  set('favorite',{profiles:profiles.map(({user_id})=>({user_id})),listings:[{listing_id:listing}]});
  set('feedback',{profiles:profiles.map(({user_id})=>({user_id})),listings:[{id:listing}],
    reviewManifest:[{source_id:feedback.id,source_sha256:legacyFeedbackReviewDigest(feedback),decision:'approved'}]});
  const readIdeaObject=async ref=>{
    assert.deepEqual(ref,{bucket:'idea-images',key:ideaImageKey,userId:visitor});
    return {bytes:image,contentType:'image/png'};
  };
  set('idea',{profiles,mediaStore,readSourceObject:readIdeaObject});
  // The queue review refers to the same deterministic private copy as the
  // coordinated idea export. This preliminary read is synthetic only.
  const ideaExport=await exportLegacyIdeas({snapshotReader:createPostgresIdeaSnapshotReader(pool),
    profiles,mediaStore,readSourceObject:readIdeaObject});
  assert.equal(ideaExport.ok,true,JSON.stringify(ideaExport));
  const ideaQueue={id:randomUUID(),idea_id:idea,user_id:visitor,school_id:school,image_path:ideaImageKey,
    status:'processing',attempts:1,next_attempt_at:'2026-11-29T13:14:15.123456Z',locked_until:null,
    last_reason_code:null,last_reason:null,created_at:'2026-11-29T13:14:15.123456Z',updated_at:'2026-11-29T13:14:15.123456Z'};
  const queueFields=Object.keys(ideaQueue),ideaQueueValues=Object.values(ideaQueue);
  await pool.query('INSERT INTO private.idea_image_moderation_queue('+queueFields.join(',')+') VALUES('+ideaQueueValues.map((_,i)=>'$'+(i+1)).join(',')+')',ideaQueueValues);
  set('idea-queue',{ideas:[{id:idea,user_id:visitor,school_id:school,image_paths:[ideaImageKey]}],
    mediaPlan:ideaExport.media,decisions:[{queue_id:ideaQueue.id,source_sha256:legacyIdeaQueueDigest(ideaQueue),
      reviewed_by:reviewer,reviewed_at:'2026-11-29T14:00:00.000000Z',decision:'requeue'}]});
  const legacyEvent={id:randomUUID(),school_id:randomUUID(),organizer_id:owner,title:'Синтетическое событие',
    description:'Описание события',image_url:sourceOrigin+'/storage/v1/object/public/event-images/'+owner+'/event.png',
    city:null,participants_needed:12,status:'pending',
    event_date:null,created_at:stamp};
  const eventValues=Object.values(legacyEvent);
  await pool.query('INSERT INTO public.events('+Object.keys(legacyEvent).join(',')+') VALUES('+eventValues.map((_,i)=>'$'+(i+1)).join(',')+')',eventValues);
  const eventDecision={
    source_digest:legacyEventRowDigest(legacyEvent),target_school_id:school,target_user_id:owner,
    event_type:'limited',max_seats:12,participants_needed_resolution:'confirmed_max_seats',
    source_status_resolution:'pending_candidate_import_hidden',target_price_text:'',target_status:'hidden',
    event_date:null,event_time:null,image_disposition:'private_media_verified',duplicate_listing_id:null,reviewed_by:reviewer
  };
  const eventMedia=await stageLegacyEventMedia(legacyEvent,{reviewDecision:eventDecision,targetUserId:owner,
    sourceOrigin,mediaStore,async readSourceObject(ref){
      assert.deepEqual(ref,{bucket:'event-images',key:owner+'/event.png',userId:owner});
      return {bytes:image,contentType:'image/png'};
    }});
  assert.equal(eventMedia.ok,true,JSON.stringify(eventMedia));
  set('legacy-event',{existingListingIds:new Set([listing]),decisions:[eventDecision],eventMedia:[eventMedia.media]});
  set('legacy-profile',{schoolIds:['synthetic-school'],avatarMedia:{sourceOrigin,mediaStore,async readSourceObject(ref){
    assert.deepEqual(ref,{bucket:'avatars',key:avatarKey,userId:owner});
    return {bytes:image,contentType:'image/png'};
  }}});
  set('listing',{profiles});
  set('message',{profiles,listings:[{listing_id:listing,owner_id:owner,school_id:school}],
    reviewManifest:[{source_id:message,source_sha256:legacyMessageReviewDigest(sourceMessage),decision:'approved'}]});
  set('safety-incident',{nowMs:Date.parse(stamp)+60000,linkedProfiles:profiles,decisions:[{
    id:incident.id,sha256:safetyIncidentReviewDigest(incident),decision:'retain_minimized'}]});
  set('school-admin-audit',{linkedProfiles:[]});
  set('school-agent-report',{reviewManifest:[]});
  set('school-role-request',{linkedProfiles:[]});
  set('submission-quota',{now:quotaNow,linkedProfiles:[{source_user_id:visitor,user_id:visitor,
    issuer:'https://synthetic.example.test',subject:visitor,school_id:school}]});
  set('suspension',{linkedProfiles:[],auditReviewManifest:[],snapshotAt:'2026-12-17T00:00:00Z'});
  const schoolAccountId=randomUUID();
  await pool.query('INSERT INTO public.school_accounts(id,user_id,school_id,account_name,is_verified,created_at) VALUES($1,$2,$3,$4,true,$5)',
    [schoolAccountId,owner,legacyEvent.school_id,'Синтетическая запись',stamp]);
  const schoolAccounts=await createPostgresSchoolAccountReader(pool).readSnapshot();
  assert.equal(schoolAccounts.ok,true);
  context['school-accounts-disposition.mjs']={decisions:[{source_id:schoolAccountId,
    source_sha256:schoolAccounts.rows[0].source_sha256,reviewed_by:reviewer,disposition:'exclude',archive_receipt:null}]};
  const archiveSnapshot=await createPostgresAgentEventArchiveReader(pool).readSnapshot();
  assert.equal(archiveSnapshot.ok,true,JSON.stringify(archiveSnapshot));
  context['legacy-agent-event-archive.mjs']={decisions:archiveSnapshot.rows.map(row=>({
    source_id:row.source_id,source_digest:row.source_digest,decision:'retain_minimized'}))};
  const queueId=randomUUID(),queueTime='2026-11-29T13:14:15.123456Z';
  const avatarQueue={id:queueId,user_id:visitor,image_path:`${visitor}/avatar_${visitor}_upload.webp`,
    status:'processing',attempts:2,next_attempt_at:queueTime,locked_until:null,last_reason_code:null,last_reason:null,
    created_at:queueTime,updated_at:queueTime};
  await pool.query('UPDATE public.profiles SET pending_avatar_request_id=$1 WHERE id=$2',[queueId,visitor]);
  const queueValues=Object.values(avatarQueue);
  await pool.query('INSERT INTO private.avatar_image_moderation_queue('+Object.keys(avatarQueue).join(',')+') VALUES('+queueValues.map((_,i)=>'$'+(i+1)).join(',')+')',queueValues);
  set('avatar-queue',{mediaStore,async readSourceObject(ref){
    assert.deepEqual(ref,{bucket:'avatars-pending',key:avatarQueue.image_path,userId:visitor});
    return {bytes:image,contentType:'image/png'};
  },reviewManifest:[{queue_id:queueId,source_sha256:legacyAvatarQueueDigest(avatarQueue),
    decision:'retain',reason_code:null,reviewed_by:reviewer,reviewed_at:'2026-11-29T14:00:00.000000Z'}]});
  const restart=createPostgresRestartSourceReader(pool);
  for(const table of ['private.fam_agent_tasks','private.fam_site_error_counts','private.fam_agent_inspector_signals']){
    const snapshot=await restart.inspect(table);assert.equal(snapshot.ok,true,JSON.stringify(snapshot));
    context['restart:'+table]={decision:{table,source_digest:snapshot.source_digest,reviewed_by:reviewer,
      disposition:'rebuild_without_replay'}};
  }
  const restartReviewVerification=makeSyntheticRestartVerification(
    Object.entries(context).filter(([key])=>key.startsWith('restart:')).map(([,value])=>value.decision),reviewer);
  const security=await inspectSourceSecurityMetadata(pool);
  assert.equal(security.ok,true,JSON.stringify(security));
  for(const category of ['constraints','triggers','policies','functions','columns','indexes','access','column_access','schema_access','function_access'])
    assert.ok(security.categories[category].length,category);
  // Only this synthetic fixture self-approves its known schema. Real reviews
  // must be provided independently and are never generated by the exporter.
  const {review:schemaSecurityReview,verification:schemaSecurityVerification}=makeSyntheticSecurityReview(security.digest);
  assert.equal((await verifySourceSecurityReview(pool,null)).code,'SOURCE_SECURITY_REVIEW_REQUIRED');
  const unreviewed=await exportLegacyMigrationSources({pool,context,maxDurationMs:120000});
  assert.equal(unreviewed.reason,'SOURCE_SECURITY_REVIEW_REQUIRED');
  const forged=await exportLegacyMigrationSources({pool,context,schemaSecurityReview,
    schemaSecurityVerification:{...schemaSecurityVerification,attestations:[]},maxDurationMs:120000});
  assert.equal(forged.reason,'SOURCE_SECURITY_REVIEW_UNVERIFIED');
  assert.equal(forged.exports,undefined);

  let storageReads=0;
  const queueImage=await sharp(image).webp().toBuffer();
  const storageObjects=new Map([
    ['idea-images/'+ideaImageKey,{bytes:image,type:'image/png'}],
    ['avatars/'+avatarKey,{bytes:image,type:'image/png'}],
    ['avatars-pending/'+avatarQueue.image_path,{bytes:queueImage,type:'image/webp'}],
  ]);
  const storage={sourceOrigin,apiKey:'sb_publishable_synthetic123456',bearerToken:'synthetic.jwt_signature.signature',
    fetchImpl:async (url,options)=>{
      storageReads++;
      const prefix=sourceOrigin+'/storage/v1/object/authenticated/';
      assert.ok(url.startsWith(prefix));
      const object=storageObjects.get(url.slice(prefix.length));
      assert.ok(object,'unexpected synthetic storage object');
      assert.equal(options.headers.authorization,'Bearer synthetic.jwt_signature.signature');
      return new Response(object.bytes,{headers:{'content-type':object.type,'content-length':String(object.bytes.length)}});
    }};
  const result=await exportLegacyMigrationSources({pool,context,storage,schemaSecurityReview,schemaSecurityVerification,restartReviewVerification,maxDurationMs:120000});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.ok(storageReads>0,'coordinated export must use the scoped storage reader');
  const covered=result.evidence.flatMap(item=>item.tables).sort();
  assert.deepEqual(covered,MIGRATION_SOURCE_CATALOG.map(item=>item.table).sort());
  assert.equal(result.live_import_authorized,false);
  assert.equal(result.scope_digest,schemaSecurityReview.digest);
  // The full catalog must also be consumable by the linked-plan assembler,
  // including grouped sources and separately guarded archive/account exports.
  const linked=prepareLinkedExportPlan(result,{requireCatalogScope:true});
  const {scope_digest: omittedScope,...unscoped}=result;
  assert.equal(prepareLinkedExportPlan(unscoped,{requireCatalogScope:true}).code,'CATALOG_SCOPE_REQUIRED');
  assert.equal(linked.ok,true,JSON.stringify(linked));
  assert.equal(linked.plans.length,25);
  assert.deepEqual(linked.separate_exports,[]);
  assert.equal(linked.plans[24].rows.find(row=>row.source_table==='public.school_accounts').receipts[0].source_id,schoolAccountId);
  assert.equal(linked.plans[23].rows[0].id,legacyEvent.id);
  assert.equal(linked.plans[22].rows[0].source_id,ideaQueue.id);
  assert.equal(linked.plans[21].rows[0].id,queueId);
  assert.equal(linked.plans[20].rows.length,1);
  assert.equal(linked.plans[16].reports[0].report_date,'2099-12-17');
  assert.equal(linked.plans[17].rows[0].id,school);
  assert.equal(linked.plans[18].rows[0].source_id,'7777777');
  assert.equal(JSON.stringify(linked.plans[18]).includes('Synthetic private event text'),false);
  const incompleteEvidence=result.evidence.filter(item=>!item.tables.includes('private.fam_agent_daily_reports'));
  const incompleteExports=result.exports.filter(item=>item.code!=='REPORT_SOURCE_EXPORTED');
  const incompleteDigest=createHash('sha256').update(JSON.stringify([
    'fam-ru-coordinated-export-v3',result.scope_digest,incompleteEvidence])).digest('hex');
  assert.equal(prepareLinkedExportPlan({...result,exports:incompleteExports,evidence:incompleteEvidence,
    manifest_digest:incompleteDigest}).code,'COMPLETE_EXPORT_COVERAGE_REQUIRED');
  assert.equal(linked.source_manifest_digest,result.manifest_digest);
  assert.equal(linked.separate_exports.includes('AGENT_EVENT_ARCHIVE'),false);
  assert.ok(linked.separate_exports.includes('LISTING_SOURCE_EXPORTED')===false);
  assert.equal(linked.live_cutover_authorized,false);
  const schools=result.exports.find(item=>item.source_table==='public.schools');
  assert.equal(schools.row_count,1);
  const exported=table=>result.exports.find(item=>item.source_table===table)
    ??result.exports.find(item=>item.source_tables?.includes(table));
  assert.equal(exported('public.profiles').stage_snapshots.length,3);
  assert.equal(exported('public.listings').mapping.listings.length,1);
  assert.equal(exported('public.favorites').mapping.rows.length,1);
  assert.equal(exported('public.messages').mapping.rows[0].body,sourceMessage.body);
  assert.equal(exported('public.ideas').content.ideas.length,1);
  assert.equal(exported('public.notification_reads').mapping.rows.length,1);
  const safetyPlan=exported('public.fam_safety_incidents').mapping;
  assert.equal(safetyPlan.rows[0].incident_id,incident.id);
  const feedbackPlan=exported('public.feedbacks').mapping;
  assert.deepEqual(feedbackPlan.rows,[feedback]);
  const quotas=exported('private.content_rate_limits').mapping;
  assert.deepEqual(quotas.rows.map(row=>[row.action,row.submission_count]),[['listing',6],['message',9]]);
  if(process.env.FAM_RU_SYNTHETIC_LINKED_YDB==='1'){
    const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT;
    if(endpoint!=='grpc://127.0.0.1:2236/local')throw Error('Isolated loopback YDB required');
    const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
    try{
      await driver.ready();
      const client=query(driver);
      const sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
      sql.begin=client.begin.bind(client);
      const schoolResult=await createSchoolCatalogYdbImporter(sql).importBatch(schools.mapping);
      assert.equal(schoolResult.ok,true,JSON.stringify(schoolResult));
      // Independent synthetic identity-provider fixture, established before backup.
      const identityScope=[owner,visitor,reviewer];
      const providerSubjects=Object.fromEntries(identityScope.map(user=>[user,'9'+String(
        BigInt('0x'+createHash('sha256').update('synthetic:'+user).digest('hex').slice(0,16))%(10n**19n)).padStart(19,'0')]));
      await rehearseSyntheticLinkedAccounts({sql,pool,exported:exported('public.profiles'),school,users:identityScope,
        subjects:providerSubjects,approvedRoles:{[reviewer]:'school_admin'}});
      const batches=[
        [createListingYdbImporter(sql),exported('public.listings').mapping],
        [createFavoriteYdbImporter(sql),exported('public.favorites').mapping],
        [createMessageYdbImporter(sql),exported('public.messages').mapping],
        [createNotificationReadYdbImporter(sql),exported('public.notification_reads').mapping],
        [createIdeaYdbImporter(sql),exported('public.ideas').content,exported('public.ideas').media],
      ];
      for(const [importer,...plans] of batches){
        const first=await importer.importBatch(...plans);
        assert.equal(first.ok,true,JSON.stringify(first));
        const repeat=await importer.importBatch(...plans);
        assert.equal(repeat.ok,true,JSON.stringify(repeat));
        assert.equal(repeat.inserted,0,JSON.stringify(repeat));
        assert.equal(repeat.unchanged,1,JSON.stringify(repeat));
      }
      const safetyImporter=createSafetyIncidentYdbImporter(sql);
      const safetyFirst=await safetyImporter.importBatch(safetyPlan);
      assert.equal(safetyFirst.ok,true,JSON.stringify(safetyFirst));
      assert.equal(safetyFirst.inserted,1);
      const safetyRepeat=await safetyImporter.importBatch(safetyPlan);
      assert.equal(safetyRepeat.ok,true,JSON.stringify(safetyRepeat));
      assert.equal(safetyRepeat.unchanged,1);
      const savedSafety=(await sql`SELECT actor_id,target_id,reviewed_by,source_origin,
        created_at=CAST(${stamp} AS Timestamp) AS exact_time FROM fam_safety_incidents
        WHERE school_id=${school} AND incident_id=${incident.id};`)[0];
      assert.deepEqual(savedSafety,[{actor_id:visitor,target_id:owner,reviewed_by:owner,
        source_origin:incident.source_origin,exact_time:true}]);
      // A null excerpt and an empty excerpt are different source values.
      await sql`UPDATE fam_safety_incidents SET evidence_excerpt=CAST('' AS Utf8?)
        WHERE school_id=${school} AND pair_fingerprint=${incident.pair_fingerprint}
          AND source_kind=${incident.source_kind} AND category=${incident.category} AND incident_id=${incident.id};`;
      assert.equal((await safetyImporter.importBatch(safetyPlan)).code,'SAFETY_INCIDENT_TARGET_CONFLICT');
      await sql`UPDATE fam_safety_incidents SET evidence_excerpt=CAST(NULL AS Utf8?)
        WHERE school_id=${school} AND pair_fingerprint=${incident.pair_fingerprint}
          AND source_kind=${incident.source_kind} AND category=${incident.category} AND incident_id=${incident.id};`;
      assert.equal((await safetyImporter.importBatch(safetyPlan)).unchanged,1);
      const feedbackImporter=createFeedbackYdbImporter(sql);
      const feedbackFirst=await feedbackImporter.importBatch(feedbackPlan);
      assert.equal(feedbackFirst.ok,true,JSON.stringify(feedbackFirst));
      assert.equal(feedbackFirst.inserted,1);
      const feedbackRepeat=await feedbackImporter.importBatch(feedbackPlan);
      assert.equal(feedbackRepeat.ok,true,JSON.stringify(feedbackRepeat));
      assert.equal(feedbackRepeat.unchanged,1);
      const savedFeedback=(await sql`SELECT event_id,user_id,text,stars,created_at=CAST(${stamp} AS Timestamp) AS exact_time
        FROM fam_feedbacks WHERE id=${feedback.id};`)[0];
      assert.deepEqual(savedFeedback,[{event_id:listing,user_id:visitor,text:feedback.text,stars:5,exact_time:true}]);
      const quotaImporter=createSubmissionQuotaYdbImporter(sql);
      const quotaFirst=await quotaImporter.importBatch(quotas);
      assert.equal(quotaFirst.ok,true,JSON.stringify(quotaFirst));
      assert.equal(quotaFirst.inserted,2);
      const quotaRepeat=await quotaImporter.importBatch(quotas);
      assert.equal(quotaRepeat.ok,true,JSON.stringify(quotaRepeat));
      assert.equal(quotaRepeat.unchanged,2);
      const stored=(await sql`SELECT action,submission_count,window_start=CAST(${messageStamp} AS Timestamp) AS exact_message
        FROM fam_submission_quotas WHERE user_id=${visitor} ORDER BY action;`)[0];
      assert.deepEqual(stored.map(row=>[row.action,Number(row.submission_count),row.exact_message]),
        [['listing',6,false],['message',9,true]]);
      // Exercise the assembled full-catalog plan, including reviewed empty
      // domains, through checkpoint creation and read-only replay.
      const runId='synthetic-linked-'+randomUUID();
      const interrupted=await rehearseSyntheticCatalogMigration({batch:result,sql,runId,mediaStore,
        async afterImport(step){if(step==='reviewed_dispositions')throw Error('synthetic interruption before checkpoint');}});
      assert.equal(interrupted.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
      assert.equal(interrupted.step,'reviewed_dispositions');
      const rehearsal=await rehearseSyntheticCatalogMigration({batch:result,sql,runId,mediaStore});
      assert.equal(rehearsal.ok,true,JSON.stringify(rehearsal));
      // The full catalog must persist its reviewed exclusions, and replay
      // must reject altered evidence without repairing it implicitly.
      const dispositionTable='public.school_accounts';
      const receipts=(await sql`SELECT decision_digest FROM fam_linked_rehearsal_dispositions
        WHERE run_id=${runId} AND source_table=${dispositionTable};`)[0];
      assert.equal(receipts.length,1);
      await sql`UPDATE fam_linked_rehearsal_dispositions SET decision_digest=${'f'.repeat(64)}
        WHERE run_id=${runId} AND source_table=${dispositionTable};`;
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,
        'LINKED_COMMITTED_TARGET_MISMATCH');
      assert.deepEqual((await sql`SELECT decision_digest FROM fam_linked_rehearsal_dispositions
        WHERE run_id=${runId} AND source_table=${dispositionTable};`)[0],[{decision_digest:'f'.repeat(64)}]);
      await sql`UPDATE fam_linked_rehearsal_dispositions SET decision_digest=${receipts[0].decision_digest}
        WHERE run_id=${runId} AND source_table=${dispositionTable};`;
      const staged=(await sql`SELECT profile_version FROM fam_legacy_migration_profiles WHERE user_id=${visitor};`)[0];
      assert.equal(staged.length,1);
      await sql`UPDATE fam_legacy_migration_profiles SET profile_version=${'0'.repeat(64)} WHERE user_id=${visitor};`;
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
      await sql`UPDATE fam_legacy_migration_profiles SET profile_version=${staged[0].profile_version} WHERE user_id=${visitor};`;
      assert.deepEqual((await sql`SELECT actor_code,task_id FROM fam_legacy_agent_event_archive WHERE source_id='7777777';`)[0],
        [{actor_code:'system',task_id:task}]);
      assert.equal((await sql`SELECT id FROM fam_agent_tasks WHERE id=${task};`)[0].length,0);
      await sql`UPDATE fam_legacy_agent_event_archive SET actor_code='redacted' WHERE source_id='7777777';`;
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
      await sql`UPDATE fam_legacy_agent_event_archive SET actor_code='system' WHERE source_id='7777777';`;
      // A full-catalog replay must reject unexpected archive records as well.
      const archiveRow=linked.plans[18].rows[0];
      await sql`INSERT INTO fam_legacy_agent_event_archive
        (source_id,task_id,event_type,actor_code,source_digest,created_at)
        VALUES ('999999',${archiveRow.task_id},${archiveRow.event_type},${archiveRow.actor_code},
          ${archiveRow.source_digest},Unwrap(CAST(${toYdbTimestamp(archiveRow.created_at)} AS Timestamp)));`;
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,
        'LINKED_COMMITTED_TARGET_MISSING');
      await sql`DELETE FROM fam_legacy_agent_event_archive WHERE source_id='999999';`;

      await sql`DELETE FROM fam_school_bootstrap_seals WHERE school_id=${school};`;
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,'LINKED_COMMITTED_TARGET_MISSING');
      assert.equal((await sql`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id=${school};`)[0].length,0);
      // Explicit repair of this synthetic seal after verifying fail-closed replay.
      assert.equal((await createSchoolCatalogYdbImporter(sql).importBatch(linked.plans[17])).ok,true);
      assert.deepEqual((await sql`SELECT summary FROM fam_agent_daily_reports WHERE report_date='2099-12-17';`)[0],
        [{summary:linked.plans[16].reports[0].summary}]);
      await sql`UPDATE fam_agent_daily_reports SET summary='synthetic corruption' WHERE report_date='2099-12-17';`;
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,'LINKED_COMMITTED_TARGET_MISMATCH');
      await sql`UPDATE fam_agent_daily_reports SET summary=${linked.plans[16].reports[0].summary} WHERE report_date='2099-12-17';`;
      const replay=await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore});
      assert.equal(replay.ok,true,JSON.stringify(replay));
      assert.deepEqual((await sql`SELECT status,is_event FROM fam_listings WHERE id=${legacyEvent.id};`)[0],
        [{status:'hidden',is_event:true}]);
      const eventBytes=await mediaStore.get(eventMedia.media.image_key);
      objects.set(eventMedia.media.image_key,Buffer.from('synthetic-corruption'));
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,
        'LINKED_COMMITTED_TARGET_MISMATCH');
      objects.set(eventMedia.media.image_key,eventBytes);
      const avatar=linked.plans[20].rows[0],avatarBytes=await mediaStore.get(avatar.image_key);
      assert.ok(avatarBytes);
      assert.deepEqual((await sql`SELECT user_id,status FROM fam_avatar_reviews WHERE id=${avatar.review_id};`)[0],
        [{user_id:owner,status:'pending'}]);
      objects.set(avatar.image_key,Buffer.from('synthetic-corruption'));
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,
        'LINKED_COMMITTED_TARGET_MISMATCH');
      objects.set(avatar.image_key,avatarBytes);
      const queued=linked.plans[21].rows[0],queuedBytes=await mediaStore.get(queued.image_key);
      assert.deepEqual((await sql`SELECT user_id,status FROM fam_avatar_reviews WHERE id=${queued.id};`)[0],
        [{user_id:visitor,status:'pending'}]);
      objects.set(queued.image_key,Buffer.from('synthetic-corruption'));
      assert.equal((await rehearseSyntheticLinkedMigration({sql,runId,plans:linked.plans,mediaStore})).code,
        'LINKED_COMMITTED_TARGET_MISMATCH');
      objects.set(queued.image_key,queuedBytes);
      const identities=await readSyntheticLinkedIdentities(sql,identityScope);
      assert.equal(identities.ok,true,identities.code);
      // A disabled target must not compare equal to the backed-up active identity.
      await sql`UPDATE fam_user_profiles SET active=false WHERE user_id=${visitor};`;
      const disabledIdentities=await readSyntheticLinkedIdentities(sql,identityScope);
      assert.equal(disabledIdentities.ok,true,disabledIdentities.code);
      assert.equal(disabledIdentities.identities.find(row=>row.user_id===visitor)?.active,false);
      assert.equal(compareSyntheticLinkedIdentities(identities.identities,disabledIdentities.identities).ok,false);
      await sql`UPDATE fam_user_profiles SET active=true WHERE user_id=${visitor};`;
      const identityKey=randomBytes(32);
      const identityBackup=sealSyntheticLinkedIdentities(identities.identities,identityKey);
      assert.equal(identityBackup.ok,true,identityBackup.code);
      const recoveredIdentities=openSyntheticLinkedIdentities(identityBackup.bytes,identityKey,identityBackup.sha256);
      assert.equal(recoveredIdentities.ok,true,recoveredIdentities.code);
      assert.deepEqual(Object.fromEntries(recoveredIdentities.identities.map(r=>[r.user_id,r.subject])),providerSubjects);
      const catalogKey=randomBytes(32);
      const sealedCatalog=await sealSyntheticCatalogBackup({sql,runId,plans:linked.plans,mediaStore,key:catalogKey});
      assert.equal(sealedCatalog.ok,true,sealedCatalog.code);
      const wrongKey=await openSyntheticCatalogBackup({...sealedCatalog,key:randomBytes(32),sql,mediaStore,
        runId:'synthetic-linked-'+randomUUID()});
      assert.equal(wrongKey.ok,false);
      const openedCatalog=await openSyntheticCatalogBackup({...sealedCatalog,key:catalogKey,sql,mediaStore,
        runId:'synthetic-linked-'+randomUUID()});
      assert.equal(openedCatalog.ok,true,JSON.stringify(openedCatalog));
      const backup=await backupSyntheticCatalogMigration({sql,runId,plans:linked.plans,mediaStore});
      assert.equal(backup.ok,true,backup.code);
      const mediaInput={recordBytes:backup.bytes,recordSha256:backup.sha256,
        profileExport:linked.plans[19],avatarQueue:linked.plans[21].exported.mapping};
      const mediaBackup=await backupSyntheticLinkedMedia(mediaInput,{readObject:key=>mediaStore.get(key)});
      assert.equal(mediaBackup.ok,true,JSON.stringify(mediaBackup));
      const decodedMedia=decodeSyntheticLinkedMedia(mediaBackup.bytes,mediaBackup.sha256,mediaInput);
      assert.equal(decodedMedia.ok,true);
      assert.ok(decodedMedia.objects.some(item=>item.key===eventMedia.media.image_key));
      const restoredObjects=new Map();
      const mediaAccess={async readObject(key){return restoredObjects.get(key)??null;},
        async putIfAbsent(key,bytes){if(restoredObjects.has(key))return false;restoredObjects.set(key,bytes);return true;}};
      const restoredMedia=await restoreSyntheticLinkedMedia(mediaBackup.bytes,mediaBackup.sha256,mediaInput,mediaAccess);
      assert.equal(restoredMedia.ok,true);
      assert.equal((await restoreSyntheticLinkedMedia(mediaBackup.bytes,mediaBackup.sha256,mediaInput,mediaAccess)).created,0);
      // The independent restore must use the recovered objects, not the
      // original bucket. Otherwise missing media in the archive stays hidden.
      const restoreMediaStore={async get(key){return restoredObjects.has(key)?Buffer.from(restoredObjects.get(key)):null;}};
      const restore=await restoreSyntheticCatalogBackup({sql,mediaStore,runId:'synthetic-linked-'+randomUUID(),
        bytes:backup.bytes,sha256:backup.sha256});
      assert.equal(restore.ok,true,JSON.stringify(restore));
      const damaged=await restoreSyntheticCatalogBackup({sql,mediaStore,runId:'synthetic-linked-'+randomUUID(),
        bytes:backup.bytes,sha256:'0'.repeat(64)});
      assert.equal(damaged.ok,false);
      const bundleKey=randomBytes(32);
      const bundle=await sealSyntheticCatalogBundle({sql,runId,plans:linked.plans,mediaStore,key:bundleKey});
      assert.equal(bundle.ok,true,bundle.code);
      assert.equal(decodeSyntheticCatalogBundle({...bundle,key:randomBytes(32)}).ok,false);
      assert.equal(decodeSyntheticCatalogBundle({...bundle,key:bundleKey,sha256:'0'.repeat(64)}).code,'CATALOG_BUNDLE_DIGEST_MISMATCH');
      // Restore from the bundle into an independent, initially empty object store.
      const bundleObjects=new Map();
      const bundleRead=async key=>bundleObjects.has(key)?Buffer.from(bundleObjects.get(key)):null;
      const bundlePut=async(key,bytes)=>{
        if(bundleObjects.has(key))return false;
        bundleObjects.set(key,Buffer.from(bytes));return true;
      };
      const restoreEndpoint=process.env.FAM_RU_SYNTHETIC_RESTORE_ENDPOINT;
      if(restoreEndpoint!=='grpc://127.0.0.1:2237/local')throw Error('Separate disposable restore YDB required');
      const restoreDriver=new Driver(restoreEndpoint,{'ydb.sdk.enable_discovery':false});
      try{
        await restoreDriver.ready();
        const target=query(restoreDriver);
        const restoreSql=(strings,...values)=>{const s=target(strings,...values);s.on('error',()=>{});return s;};
        restoreSql.begin=target.begin.bind(target);
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0);
        const restoreRun='synthetic-linked-'+randomUUID();
        const bundleOptions={...bundle,key:bundleKey,sql:restoreSql,runId:restoreRun,readObject:bundleRead,putIfAbsent:bundlePut};
        // Even an account with no dependent records must be linked before a
        // complete catalog can be reported as imported. The atomic attempt
        // must leave no staged schools or checkpoints behind.
        const unlinkedRun='synthetic-linked-'+randomUUID();
        const unlinkedRehearsal=await rehearseAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:unlinkedRun,mediaStore});
        assert.equal(unlinkedRehearsal.code,'ATOMIC_CATALOG_ROLLED_BACK');
        assert.equal(unlinkedRehearsal.reason,'CATALOG_ACCOUNT_LINKS_REQUIRED');
        assert.equal((await restoreSql`SELECT id FROM fam_schools LIMIT 1;`)[0].length,0);
        assert.equal((await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id=${unlinkedRun};`)[0].length,0);
        const verifiedRun='synthetic-linked-'+randomUUID();
        const verified=await rehearseAndRollbackAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:verifiedRun,mediaStore,async linkSyntheticIdentities({sql:transaction,missingUserIds}){
            assert.deepEqual(missingUserIds,[...identityScope].sort());
            await rehearseSyntheticLinkedAccounts({sql:transaction,pool,exported:exported('public.profiles'),
              school,users:missingUserIds,subjects:providerSubjects,approvedRoles:{[reviewer]:'school_admin'}});
          }});
        assert.equal(verified.code,'SYNTHETIC_CATALOG_VERIFIED_AND_ROLLED_BACK',JSON.stringify(verified));
        assert.equal((await restoreSql`SELECT user_id FROM fam_user_profiles LIMIT 1;`)[0].length,0);
        assert.equal((await restoreSql`SELECT id FROM fam_schools LIMIT 1;`)[0].length,0);
        const atomicRun='synthetic-linked-'+randomUUID();
        const atomicInterrupted=await rehearseAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:atomicRun,mediaStore,interruptAfter:'school_catalog'});
        assert.equal(atomicInterrupted.code,'ATOMIC_CATALOG_ROLLED_BACK');
        assert.equal(atomicInterrupted.step,'school_catalog');
        assert.equal((await restoreSql`SELECT id FROM fam_schools LIMIT 1;`)[0].length,0);
        assert.equal((await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id=${atomicRun};`)[0].length,0);
        const interruptedMedia=await restoreSyntheticCatalogBundle({...bundleOptions,async putIfAbsent(key,bytes){
          if(bundleObjects.size===1)throw Error('synthetic object storage interruption');
          return bundlePut(key,bytes);
        }});
        assert.equal(interruptedMedia.code,'LINKED_MEDIA_RESTORE_FAILED');
        assert.equal(bundleObjects.size,1);
        assert.equal((await restoreSql`SELECT id FROM fam_schools LIMIT 1;`)[0].length,0);
        const interrupted=await restoreSyntheticCatalogBundle({...bundleOptions,async afterImport(step){
          if(step==='school_catalog')throw Error('synthetic interruption after catalog');
        }});
        assert.equal(interrupted.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
        assert.deepEqual((await restoreSql`SELECT id FROM fam_schools WHERE id=${school};`)[0],[{id:school}]);
        const stagedOnly=await restoreSyntheticCatalogBundle({...bundleOptions,async afterImport(step){
            if(step==='legacy_profiles')throw Error('synthetic interruption after profile staging');
          }});
        assert.equal(stagedOnly.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
        assert.equal((await restoreSql`SELECT user_id FROM fam_legacy_migration_profiles WHERE user_id=${visitor};`)[0].length,1);
        assert.equal((await restoreSql`SELECT user_id FROM fam_user_profiles WHERE user_id=${visitor};`)[0].length,0);
        // The records-only and encrypted-records entry points must enforce
        // the same identity gate as the full bundle, including on resume.
        const directUnlinked=await restoreSyntheticCatalogBackup({sql:restoreSql,
          mediaStore:{get:bundleRead},runId:restoreRun,bytes:backup.bytes,sha256:backup.sha256});
        assert.equal(directUnlinked.code,'CATALOG_ACCOUNT_LINKS_REQUIRED');
        const encryptedUnlinked=await openSyntheticCatalogBackup({...sealedCatalog,key:catalogKey,
          sql:restoreSql,mediaStore:{get:bundleRead},runId:restoreRun});
        assert.equal(encryptedUnlinked.code,'CATALOG_ACCOUNT_LINKS_REQUIRED');
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0,
          'no dependent rows may be restored through an unlinked records archive');
        const unlinked=await restoreSyntheticCatalogBundle(bundleOptions);
        assert.equal(unlinked.code,'CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION');
        assert.equal(unlinked.live_cutover_authorized,false);
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0,
          'dependent records must not be imported before identity proof');
        let hookCalls=0,requestedIds;
        const unproven=await restoreSyntheticCatalogBundle({...bundleOptions,async linkVerifiedSyntheticIdentities(missing){
          hookCalls++;
          requestedIds=missing.map(row=>row.user_id).sort();
          // A callback returning without proof must never unlock dependent records.
        }});
        assert.equal(hookCalls,1);
        assert.deepEqual(requestedIds,[...identityScope].sort());
        assert.equal(unproven.code,'CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION');
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0);
        const linkRecovery=createSyntheticRecoveryLinker({sql:restoreSql,pool,exported:exported('public.profiles'),
          school,subjects:providerSubjects,approvedRoles:{[reviewer]:'school_admin'}});
        let linkedByHook=false, stoppedBefore;
        const interruptedLink=await restoreSyntheticCatalogBundle({...bundleOptions,
          async linkVerifiedSyntheticIdentities(missing){
            await linkRecovery(missing);
            linkedByHook=true;
          },
          async beforeImport(step){
            if(linkedByHook){stoppedBefore=step;throw Error('synthetic cancellation before dependent write');}
          }});
        assert.equal(linkedByHook,true);
        assert.ok(stoppedBefore&&stoppedBefore!=='legacy_profiles');
        assert.equal(interruptedLink.code,'LINKED_REHEARSAL_INTERRUPTED_OR_FAILED');
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0);
        const restoredIdentities=await readSyntheticLinkedIdentities(restoreSql,identityScope);
        assert.equal(restoredIdentities.ok,true,restoredIdentities.code);
        assert.equal(compareSyntheticLinkedIdentities(recoveredIdentities.identities,restoredIdentities.identities).ok,true);
        // A pre-existing role conflict must stop recovery before any object write.
        const conflicting=restoredIdentities.identities[0];
        let attemptedObjectWrites=0;
        await restoreSql`UPDATE fam_user_profiles SET role=${conflicting.role==='student'?'council_member':'student'}
          WHERE user_id=${conflicting.user_id};`;
        try {
          const rejected=await restoreSyntheticCatalogBundle({...bundleOptions,readObject:async()=>null,
            async putIfAbsent(){attemptedObjectWrites++;return true;}});
          assert.equal(rejected.code,'CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION');
          assert.equal(attemptedObjectWrites,0);
        } finally {
          await restoreSql`UPDATE fam_user_profiles SET role=${conflicting.role} WHERE user_id=${conflicting.user_id};`;
        }
        const changed=restoredIdentities.identities.map(r=>({...r}));
        changed[0].subject='99999999999999999999';
        assert.equal(compareSyntheticLinkedIdentities(recoveredIdentities.identities,changed).ok,false);
        const dryRun='synthetic-linked-'+randomUUID();
        const verifiedRollback=await rehearseAndRollbackAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:dryRun,mediaStore:restoreMediaStore});
        assert.equal(verifiedRollback.code,'SYNTHETIC_CATALOG_VERIFIED_AND_ROLLED_BACK',JSON.stringify(verifiedRollback));
        assert.equal(verifiedRollback.rolled_back,true);
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0,
          'a fully verified dry run leaves no imported listings');
        assert.equal((await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id=${dryRun};`)[0].length,0);
        const afterDryRun=await readSyntheticLinkedIdentities(restoreSql,identityScope);
        assert.equal(compareSyntheticLinkedIdentities(restoredIdentities.identities,afterDryRun.identities).ok,true,
          'pre-existing account links survive rollback');
        const middleRun='synthetic-linked-'+randomUUID();
        const middleAtomic=await rehearseAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:middleRun,mediaStore:restoreMediaStore,interruptAfter:'messages'});
        assert.equal(middleAtomic.code,'ATOMIC_CATALOG_ROLLED_BACK');
        assert.equal(middleAtomic.step,'messages');
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0);
        assert.equal((await restoreSql`SELECT id FROM fam_messages LIMIT 1;`)[0].length,0);
        assert.equal((await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id=${middleRun};`)[0].length,0);
        const lateAtomicRun='synthetic-linked-'+randomUUID();
        const lateAtomic=await rehearseAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:lateAtomicRun,mediaStore:restoreMediaStore,interruptAfter:'reviewed_dispositions'});
        assert.equal(lateAtomic.code,'ATOMIC_CATALOG_ROLLED_BACK');
        assert.equal(lateAtomic.step,'reviewed_dispositions');
        assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,0);
        assert.equal((await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id=${lateAtomicRun};`)[0].length,0);
        // A link may change after the initial verification. The next checkpoint
        // must not be committed and subsequent dependent imports must stop.
        const monitored=restoredIdentities.identities[0];
        const revokedRun=restoreRun;
        let changedDuringRestore=false;
        try {
          const revoked=await restoreSyntheticCatalogBundle({...bundleOptions,runId:revokedRun,
            async afterImport(step){
              if(step==='listings'){
                await restoreSql`UPDATE fam_user_profiles SET role=${monitored.role==='student'?'council_member':'student'}
                  WHERE user_id=${monitored.user_id};`;
                changedDuringRestore=true;
              }
            }});
          assert.equal(changedDuringRestore,true);
          assert.equal(revoked.code,'CATALOG_RESTORE_IDENTITIES_REQUIRE_VERIFICATION');
          assert.equal((await restoreSql`SELECT id FROM fam_listings LIMIT 1;`)[0].length,1);
          assert.equal((await restoreSql`SELECT user_id FROM fam_favorites LIMIT 1;`)[0].length,0);
          assert.equal((await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints
            WHERE run_id=${revokedRun};`)[0].length,3,'changed identity must prevent the next checkpoint');
        } finally {
          if(changedDuringRestore)await restoreSql`UPDATE fam_user_profiles SET role=${monitored.role}
            WHERE user_id=${monitored.user_id};`;
        }
        const bundleRestore=await restoreSyntheticCatalogBundle(bundleOptions);
        assert.equal(bundleRestore.ok,true,JSON.stringify(bundleRestore));
        assert.equal(bundleRestore.objects_created,0);
        assert.equal(bundleRestore.objects_verified,decodedMedia.objects.length);
        assert.equal(compareSyntheticLinkedIdentities(bundleRestore.identity_evidence,restoredIdentities.identities).ok,true);
        const completeRun='synthetic-linked-'+randomUUID();
        const atomicComplete=await rehearseAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:completeRun,mediaStore:restoreMediaStore});
        assert.equal(atomicComplete.ok,true,JSON.stringify(atomicComplete));
        const reused=await rehearseAtomicSyntheticCatalogMigration({batch:result,sql:restoreSql,
          runId:completeRun,mediaStore:restoreMediaStore});
        assert.equal(reused.code,'ATOMIC_CATALOG_RUN_NOT_FRESH');
        const fresh=await restoreSyntheticCatalogBackup({sql:restoreSql,mediaStore:restoreMediaStore,runId:restoreRun,bytes:backup.bytes,sha256:backup.sha256});
        assert.equal(fresh.ok,true,JSON.stringify(fresh));
        assert.equal((await restoreSyntheticCatalogBackup({sql:restoreSql,mediaStore:restoreMediaStore,runId:restoreRun,bytes:backup.bytes,sha256:backup.sha256})).ok,true);
        assert.deepEqual((await restoreSql`SELECT body FROM fam_messages WHERE id=${message};`)[0],[{body:sourceMessage.body}]);
        const directRun='synthetic-linked-'+randomUUID();
        let changedDirect=false;
        try {
          const stopped=await restoreSyntheticCatalogBackup({sql:restoreSql,mediaStore:restoreMediaStore,
            runId:directRun,bytes:backup.bytes,sha256:backup.sha256,async afterImport(step){
              if(step==='listings'){
                await restoreSql`UPDATE fam_user_profiles SET active=false WHERE user_id=${monitored.user_id};`;
                changedDirect=true;
              }
            }});
          assert.equal(stopped.code,'SYNTHETIC_CATALOG_IDENTITY_CONFLICT');
          assert.equal(changedDirect,true);
          const checkpoints=(await restoreSql`SELECT step_number FROM fam_linked_rehearsal_checkpoints
            WHERE run_id=${directRun};`)[0];
          assert.equal(checkpoints.length,3,'changed identity must prevent the listing checkpoint and later steps');
        } finally {
          if(changedDirect)await restoreSql`UPDATE fam_user_profiles SET active=true WHERE user_id=${monitored.user_id};`;
        }
      }finally{await restoreDriver.close();}
      console.log('POSTGRES_YDB_COMPLETE_MINIMAL_PASS: coordinated export, linked accounts and repeated imports');
    }finally{
      // The next synthetic rehearsal requires its own exact school catalogue.
      // Remove only the school created by this fixture in the disposable YDB.
      if(driver)try{
        const cleanup=query(driver);
        const statement=cleanup`DELETE FROM fam_schools WHERE id=${school};`;
        statement.on('error',()=>{});
        await statement;
        const reportCleanup=cleanup`DELETE FROM fam_agent_daily_reports WHERE report_date='2099-12-17';`;
        reportCleanup.on('error',()=>{});
        await reportCleanup;
        const archiveCleanup=cleanup`DELETE FROM fam_legacy_agent_event_archive WHERE source_id='7777777';`;
        archiveCleanup.on('error',()=>{});
        await archiveCleanup;
      }finally{await driver.close();}
    }
  }
  // An auth-only account is invisible to a profile-led LEFT JOIN. It must
  // block the account snapshot until its disposition has been reviewed.
  const orphanId=randomUUID();
  const orphanInsert=await pool.query('INSERT INTO auth.users(id,is_anonymous) VALUES($1,false)',[orphanId]);
  assert.equal(orphanInsert.rowCount,1);
  const orphan=await createPostgresLegacyProfileSnapshotReader(pool).readSnapshot();
  assert.equal(orphan.code,'PROFILE_AUTH_WITHOUT_PROFILE');
  assert.equal(orphan.rows,undefined);
  const blocked=await exportLegacyMigrationSources({pool,context,storage,schemaSecurityReview,schemaSecurityVerification,restartReviewVerification,maxDurationMs:120000});
  assert.equal(blocked.reason,'PROFILE_AUTH_WITHOUT_PROFILE');
  assert.equal(blocked.exports,undefined);
  // Synthetic encrypted archive of the exact minimal PostgreSQL evidence.
  const canonical=(await pool.query('SELECT jsonb_build_array($1::text,NULL::text,NULL::text,false)::text AS payload',[orphanId])).rows[0].payload;
  const payload=Buffer.from(canonical),sha=createHash('sha256').update(payload).digest('hex');
  const archiveObjects=new Map();
  const archive=createSyntheticRestrictedArchive({environment:'synthetic',key:randomBytes(32),
    authorizeReview:async x=>x.sourceTable==='auth.users'&&x.reviewedBy===reviewer,
    store:{async putIfAbsent(key,bytes){if(!archiveObjects.has(key))archiveObjects.set(key,bytes);},
      async get(key){return archiveObjects.get(key);}}});
  const sealed=await archive.archive({sourceTable:'auth.users',sourceId:orphanId,sourceSha256:sha,reviewedBy:reviewer,payload});
  assert.equal(sealed.ok,true);
  const decision={source_id:orphanId,source_sha256:sha,reviewed_by:reviewer,archive_receipt:sealed.receipt};
  context['legacy-profile-source-export.mjs'].orphanAccountReview={decisions:[decision],async verifyArchiveReceipt(d){
    const restored=await archive.restore({sourceTable:d.source_table,sourceId:d.source_id,
      sourceSha256:d.source_sha256,reviewedBy:d.reviewed_by,receipt:d.archive_receipt});
    return restored.ok&&createHash('sha256').update(restored.bytes).digest('hex')===d.source_sha256;
  }};
  const reviewed=await exportLegacyMigrationSources({pool,context,storage,schemaSecurityReview,schemaSecurityVerification,restartReviewVerification,maxDurationMs:120000});
  assert.equal(reviewed.ok,true,JSON.stringify(reviewed));
  const reviewedProfiles=reviewed.exports.find(x=>x.code==='LEGACY_PROFILES_EXPORTED');
  assert.deepEqual(reviewedProfiles.auth_orphan_archive_receipts,[decision]);
  // A typmod change keeps information_schema.data_type unchanged. It must
  // invalidate the signed review before any application rows are exported.
  await pool.query('ALTER TABLE public.schools ALTER COLUMN name TYPE varchar(100)');
  const narrowSecurity=await inspectSourceSecurityMetadata(pool);
  const narrowReview=makeSyntheticSecurityReview(narrowSecurity.digest);
  await pool.query('ALTER TABLE public.schools ALTER COLUMN name TYPE varchar(200)');
  assert.equal((await verifySourceSecurityReview(pool,narrowReview.review,narrowReview.verification)).code,
    'SOURCE_SECURITY_REVIEW_MISMATCH');
  await pool.query('ALTER TABLE public.schools ALTER COLUMN name TYPE text');
  await pool.query('ALTER POLICY synthetic_school_policy ON public.schools USING (false)');
  assert.equal((await verifySourceSecurityReview(pool,schemaSecurityReview,schemaSecurityVerification)).code,'SOURCE_SECURITY_REVIEW_MISMATCH');
  const changed=await exportLegacyMigrationSources({pool,context,storage,schemaSecurityReview,schemaSecurityVerification,restartReviewVerification,maxDurationMs:120000});
  assert.equal(changed.reason,'SOURCE_SECURITY_REVIEW_MISMATCH');
  assert.equal(changed.exports,undefined);
  await pool.query(`ALTER POLICY synthetic_school_policy ON public.schools USING (true);
    CREATE OR REPLACE FUNCTION auth.synthetic_auth_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;`);
  assert.equal((await verifySourceSecurityReview(pool,schemaSecurityReview,schemaSecurityVerification)).code,'SOURCE_SECURITY_REVIEW_MISMATCH');
  await pool.query('ALTER TABLE public.schools ADD COLUMN unexpected text');
  const drift=await exportLegacyMigrationSources({pool,context,storage,schemaSecurityReview,schemaSecurityVerification,restartReviewVerification,maxDurationMs:120000});
  assert.equal(drift.code,'COORDINATED_SOURCE_CATALOG_MISMATCH');
  assert.equal(drift.reason,'SOURCE_SCHEMA_SHAPE_REVIEW_REQUIRED');
  assert.equal(drift.exports,undefined);
  console.log('POSTGRES_COMPLETE_MINIMAL_EXPORT_PASS: all catalogued sources, linked synthetic records, explicit empty dispositions, shared snapshot');
}finally{await pool.end();await control.end();}
