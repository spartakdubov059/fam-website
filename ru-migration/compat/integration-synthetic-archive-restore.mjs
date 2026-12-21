import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,readdir,rm,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifySyntheticAttachmentReconciliation} from './verify-synthetic-attachment-reconciliation.mjs';
import {Driver} from '@ydbjs/core';
import {query} from '@ydbjs/query';
import {encodeSyntheticProfileIntegratedBackup,decodeSyntheticProfileIntegratedBackup} from './synthetic-profile-integrated-backup.mjs';
import {verifySyntheticInventoryAcceptance} from './verify-synthetic-inventory-acceptance.mjs';
import {stageSyntheticObjects} from './synthetic-object-staging.mjs';
// Hard-coded loopback database and synthetic fixture. No production route or importer.
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function makeFixture(){
 const a='synthetic-restore-owner',b='synthetic-restore-member',s='synthetic-restore-school',l='synthetic-restore-listing';
 const created_at='2026-11-24T12:00:00.000Z';
 const pulseCreatedAt='2026-11-24T11:59:59.000Z',pulseStart='2099-11-24T12:00:00.000Z',pulseEnd='2099-11-25T12:00:00.000Z';
 const accounts=[{user_id:a,school_id:s,role:'council_member',active:true},{user_id:b,school_id:s,role:'student',active:false},{user_id:'synthetic-restore-parent',school_id:s,role:'student',active:true}];
 const profiles=[{user_id:a,first_name:'synthetic:First',last_name:'synthetic:Last',class_name:'8Б',city:null,avatar_url:'',person_type:'student',staff_position:null,staff_verification_status:'not_required'},
  {user_id:b,first_name:'synthetic:Staff',last_name:null,class_name:null,city:'',avatar_url:null,person_type:'school_staff',staff_position:'synthetic:Teacher',staff_verification_status:'pending'},
  {user_id:'synthetic-restore-parent',first_name:'synthetic:Parent',last_name:'',class_name:null,city:null,avatar_url:null,person_type:'parent',staff_position:null,staff_verification_status:'not_required'}];
 const content={profiles:accounts.map(({user_id,school_id})=>({user_id,school_id})),listings:[{id:l,user_id:a,school_id:s,image_key:'synthetic-restore-listing-image'}],ideas:[{id:'synthetic-restore-idea',user_id:b,school_id:s}],messages:[{id:'synthetic-restore-message',sender_id:b,receiver_id:a,school_id:s,listing_id:l}],pending_messages:[{id:'synthetic-restore-pending',sender_id:a,receiver_id:b,school_id:s,listing_id:l}],favorites:[{user_id:b,listing_id:l}],media:[{object_key:'synthetic-restore-listing-image',user_id:a},{object_key:'synthetic-restore-idea-image',user_id:b},{object_key:'synthetic-restore-idea-image-2',user_id:b}],idea_images:[{idea_id:'synthetic-restore-idea',image_index:0,object_key:'synthetic-restore-idea-image',user_id:b,school_id:s},{idea_id:'synthetic-restore-idea',image_index:1,object_key:'synthetic-restore-idea-image-2',user_id:b,school_id:s}]};
 const payloads={listings:[{id:l,title:'synthetic:restore event',description:'synthetic:restore description',created_at}],ideas:[{id:content.ideas[0].id,body:'synthetic:restore idea',created_at}],messages:[{id:content.messages[0].id,body:'synthetic:approved body',created_at}],pending_messages:[{id:content.pending_messages[0].id,body:'synthetic:pending body',created_at}]};
 const activity={listing_event_fields:[{id:l,is_event:true,event_date:'2026-11-25',event_time:'10:00',event_type:'limited',max_seats:1}],event_registrations:[{event_id:l,user_id:b,school_id:s,status:'confirmed',created_at}],event_occupancy:[{event_id:l,taken:1}],announcements:[{announcement_id:'synthetic-restore-news',school_id:s,author_id:a,title:'synthetic:notice',body:'synthetic:notice text',kind:'news',event_starts_at:null,created_at:pulseCreatedAt,published_at:pulseStart,expires_at:pulseEnd}],polls:[{poll_id:'synthetic-restore-poll',school_id:s,author_id:a,question:'synthetic:question',options:['synthetic:yes','synthetic:no'],created_at:pulseStart,closes_at:pulseEnd}],votes:[{poll_id:'synthetic-restore-poll',voter_id:b,school_id:s,choice_index:1,created_at:pulseStart}]};
 const files=content.media.map(row=>({object_key:row.object_key,bytes:Buffer.from('synthetic:'+row.object_key)}));
 const objects=content.media.map((row,index)=>({...row,byte_length:files[index].bytes.length,sha256:hash(files[index].bytes)}));
 const state={listings:[{id:l,category:'Мероприятия',price_text:'Бесплатно',status:'active',photo_status:'approved'}],
  ideas:[{id:content.ideas[0].id,image_status:'pending',ai_status:'pending',ai_summary:'',ai_reason:'synthetic:review',admin_status:'new'}],
  messages:[{id:content.messages[0].id,is_read:true}],
  favorites:content.favorites.map(row=>({...row,created_at:'2026-11-24T13:00:00.000Z'})),
  media:content.media.map(({object_key})=>({object_key,status:'linked',claim_token:'',created_at:'2026-11-24T11:00:00.000Z',claim_until:'2026-11-24T11:00:01.000Z'})),
  idea_images:content.idea_images.map(({idea_id,image_index})=>({idea_id,image_index,created_at:'2026-11-24T12:00:01.000Z'}))};
 return {snapshot:{snapshot_id:'synthetic-restore-batch',accounts,content,objects,payloads,activity},files,state,profiles};
}
async function run(){
 const endpoint=process.env.FAM_RU_SYNTHETIC_YDB_ENDPOINT??'grpc://127.0.0.1:2136/local';
 if(!['grpc://127.0.0.1:2136/local','grpc://127.0.0.1:2236/local'].includes(endpoint))throw Error('Loopback YDB required');
 const driver=new Driver(endpoint,{'ydb.sdk.enable_discovery':false});
 let dir;
 try{
  await driver.ready();
  const client=query(driver);
  const sql=(strings,...values)=>{const stmt=client(strings,...values);stmt.on('error',()=>{});return stmt;};
  sql.begin=client.begin.bind(client);
  const {snapshot:source,files,state,profiles}=makeFixture();
  const operational={snapshot_id:source.snapshot_id,
   notifications:[{notification_id:'synthetic-restore-notice',user_id:'synthetic-restore-parent',school_id:'synthetic-restore-school',kind:'message',read:true,created_at:'2026-11-24T12:00:00.000Z'}],
   suspensions:[{suspension_id:'synthetic-restore-restriction',user_id:'synthetic-restore-parent',school_id:'synthetic-restore-school',active:true,reason_code:'synthetic-rule',expires_at:'2026-11-25T12:00:00.000Z'}],
   deletion_requests:[{request_id:'synthetic-restore-deletion',user_id:'synthetic-restore-parent',school_id:'synthetic-restore-school',status:'pending',created_at:'2026-11-24T12:00:00.000Z'}],
   role_requests:[{request_id:'synthetic-restore-role',user_id:'synthetic-restore-parent',school_id:'synthetic-restore-school',role:'council_member',status:'pending',created_at:'2026-11-24T12:00:00.000Z'}],
   admin_audit:[{audit_id:'synthetic-restore-audit',school_id:'synthetic-restore-school',actor_id:'synthetic-restore-owner',action:'revoke_role',entity_id:'synthetic-restore-parent',created_at:'2026-11-24T12:00:00.000Z'}],
   safety_incidents:[{incident_id:'synthetic-restore-incident',school_id:'synthetic-restore-school',actor_id:'synthetic-restore-parent',category:'synthetic-category',level:'low',created_at:'2026-11-24T12:00:00.000Z'}]};
  const archive=encodeSyntheticProfileIntegratedBackup(source,files,state,profiles,operational);
  assert.equal(archive.ok,true);
  const decoded=decodeSyntheticProfileIntegratedBackup(archive.bytes,archive.sha256);
  assert.equal(decoded.ok,true);
  assert.equal(decodeSyntheticProfileIntegratedBackup(archive.bytes,'0'.repeat(64)).code,'BACKUP_DIGEST_MISMATCH');
  const snap=decoded.snapshot,storedState=decoded.state,storedProfiles=decoded.profiles;
  assert.deepEqual(decoded.operational,operational);
  const notice=decoded.operational.notifications[0],restriction=decoded.operational.suspensions[0];
  const deletion=decoded.operational.deletion_requests[0],role=decoded.operational.role_requests[0];
  const audit=decoded.operational.admin_audit[0],incident=decoded.operational.safety_incidents[0];
  const issuerId=source.accounts[0].user_id,restrictionCreated=notice.created_at;
  // Expected fixture inventory, deliberately independent of the archive row counts.
  const expectedInventory={snapshot_id:'synthetic-restore-batch',counts:{profiles:3,listings:1,ideas:1,messages:1,pending_messages:1,favorites:1,media:3,idea_images:2,event_registrations:1,event_occupancy:1,announcements:1,polls:1,votes:1}};
  const profileDetails=new Map(storedProfiles.map(row=>[row.user_id,row]));
  const [listingState]=storedState.listings,[ideaState]=storedState.ideas,[messageState]=storedState.messages,[favoriteState]=storedState.favorites;
  const mediaStates=new Map(storedState.media.map(row=>[row.object_key,row]));
  const imageStates=new Map(storedState.idea_images.map(row=>[JSON.stringify([row.idea_id,row.image_index]),row]));
  // Only decoded, validated synthetic keys are used as file names. Failed staging is removed in full.
  const interruptedRoot=await mkdtemp(join(tmpdir(),'fam-ru-stage-parent-'));
  try{
   let writes=0;
   await assert.rejects(()=>stageSyntheticObjects(decoded.objects,{root:interruptedRoot,writeObject:async(...args)=>{
    if(++writes===2)throw Error('synthetic extraction interruption');
    return writeFile(...args);
   }}),/synthetic extraction interruption/);
   assert.deepEqual(await readdir(interruptedRoot),[],'interrupted file staging must leave no partial archive directory');
  }finally{await rm(interruptedRoot,{recursive:true,force:true});}
  dir=await stageSyntheticObjects(decoded.objects);
  const inventory=async owners=>{
   const names=await readdir(dir);
   const expected=new Map(owners.map(row=>[row.object_key,row.user_id]));
   assert.deepEqual(names.sort(),[...expected.keys()].sort(),'attachment inventory mismatch');
   return Promise.all(names.map(async object_key=>{const bytes=await readFile(join(dir,object_key));return {object_key,user_id:expected.get(object_key),byte_length:bytes.length,sha256:hash(bytes)};}));
  };
  const verifyFiles=async()=>{
   const targetObjects=await inventory(snap.content.media);
   const result=verifySyntheticAttachmentReconciliation({expectedMedia:snap.content.media,sourceObjects:snap.objects,targetObjects});
   assert.equal(result.ok,true,JSON.stringify(result));
  };
  const [listing]=snap.content.listings,[payload]=snap.payloads.listings,[event]=snap.activity.listing_event_fields;
  const [reg]=snap.activity.event_registrations,[occupancy]=snap.activity.event_occupancy;
  const [approved]=snap.content.messages,[pending]=snap.content.pending_messages;
  const [approvedPayload]=snap.payloads.messages,[pendingPayload]=snap.payloads.pending_messages;
  const school=listing.school_id,issuer='https://synthetic.invalid';
  const [idea]=snap.content.ideas,[ideaPayload]=snap.payloads.ideas,[favorite]=snap.content.favorites;
  const [announcement]=snap.activity.announcements,[poll]=snap.activity.polls,[vote]=snap.activity.votes;
  // This is an intentionally fixed fixture, not an arbitrary import API. Never consume an external archive.
  // Fixed fixture: explicit coverage and no external input.
  assert.equal(snap.content.media.length,3);assert.equal(snap.objects.length,3);
  assert.equal(snap.content.idea_images.length,2);
  for(const rows of [snap.content.listings,snap.content.messages,snap.content.pending_messages,snap.activity.listing_event_fields,snap.activity.event_registrations,snap.activity.event_occupancy,snap.content.ideas,snap.content.favorites,snap.activity.announcements,snap.activity.polls,snap.activity.votes])assert.equal(rows.length,1);
  const read=async tx=>{
   const profiles=(await tx`SELECT issuer, subject, user_id, school_id, role, active, first_name,last_name,class_name,city,avatar_url,person_type,staff_position,staff_verification_status FROM fam_user_profiles WHERE school_id = ${school};`)[0];
   const listings=(await tx`SELECT id,user_id,school_id,image_key,title,description,created_at,is_event,event_date,event_time,event_type,max_seats,category,price_text,photo_status,status FROM fam_listings WHERE id = ${listing.id};`)[0];
   const messages=(await tx`SELECT id,sender_id,receiver_id,school_id,listing_id,body,created_at,is_read FROM fam_messages WHERE listing_id = ${listing.id};`)[0];
   const pendingMessages=(await tx`SELECT id,sender_id,receiver_id,school_id,listing_id,body,created_at FROM fam_pending_messages WHERE listing_id = ${listing.id};`)[0];
   const registrations=(await tx`SELECT event_id,user_id,school_id,status,created_at FROM fam_event_registrations WHERE event_id = ${listing.id};`)[0];
   const occupancies=(await tx`SELECT event_id,taken FROM fam_event_occupancy WHERE event_id = ${listing.id};`)[0];
   const ideas=(await tx`SELECT id,user_id,school_id,text,created_at,image_status,ai_status,ai_summary,ai_reason,admin_status FROM fam_ideas WHERE school_id = ${school};`)[0];
   const favorites=(await tx`SELECT user_id,listing_id,created_at FROM fam_favorites WHERE listing_id = ${listing.id};`)[0];
   const announcements=(await tx`SELECT announcement_id,school_id,author_id,title,body,kind,event_starts_at,created_at,published_at,expires_at FROM fam_school_announcements WHERE school_id = ${school};`)[0];
   const polls=(await tx`SELECT poll_id,school_id,author_id,question,options_json,closes_at,created_at FROM fam_school_polls WHERE school_id = ${school};`)[0];
   const votes=(await tx`SELECT poll_id,voter_id,school_id,choice_index,created_at FROM fam_school_poll_votes WHERE poll_id = ${poll.poll_id};`)[0];
   const media=(await tx`SELECT object_key,user_id,created_at,status,claim_token,claim_until FROM fam_pending_media WHERE user_id = ${listing.user_id} OR user_id = ${idea.user_id};`)[0];
   const ideaImages=(await tx`SELECT idea_id,image_index,object_key,user_id,school_id,created_at FROM fam_idea_images WHERE idea_id = ${idea.id};`)[0];
   const notices=(await tx`SELECT user_id,notification_key,read_at FROM fam_notification_reads WHERE user_id=${notice.user_id} AND notification_key=${notice.notification_id};`)[0];
   const restrictions=(await tx`SELECT school_id,target_id,suspension_id,target_role,duration_hours,reason,status,issued_by,created_at,expires_at,lifted_by,lifted_at FROM fam_account_suspensions WHERE target_id=${restriction.user_id} AND suspension_id=${restriction.suspension_id};`)[0];
   const locks=(await tx`SELECT target_id,school_id,suspension_id,created_at FROM fam_account_suspension_open WHERE target_id=${restriction.user_id};`)[0];
   const deletions=(await tx`SELECT request_id,school_id,requester_id,target_id,target_role,reason_code,reason,status,reviewed_by,reviewed_at,review_note,created_at FROM fam_account_deletion_requests WHERE target_id=${deletion.user_id};`)[0];
   const deletionLocks=(await tx`SELECT target_id,request_id,school_id,created_at FROM fam_account_deletion_open WHERE target_id=${deletion.user_id};`)[0];
   const roles=(await tx`SELECT issuer,subject,request_id,user_id,school_id,requested_role,status,review_started_by,review_started_at,reviewed_by,reviewed_at,review_note,created_at FROM fam_school_role_requests WHERE user_id=${role.user_id};`)[0];
   const roleHistory=(await tx`SELECT event_id,request_id,school_id,actor_id,requested_role,action,status,review_note,created_at FROM fam_school_role_request_audit WHERE request_id=${role.request_id};`)[0];
   const audits=(await tx`SELECT event_id,school_id,actor_id,target_id,action,previous_role,created_at FROM fam_school_admin_audit WHERE event_id=${audit.audit_id};`)[0];
   const incidents=(await tx`SELECT school_id,pair_fingerprint,source_kind,category,incident_id,severity,created_at,reviewed_at,reviewed_by,actor_id,target_id,source_origin,evidence_excerpt FROM fam_safety_incidents WHERE school_id=${incident.school_id} AND incident_id=${incident.incident_id};`)[0];
   return {profiles,listings,messages,pendingMessages,registrations,occupancies,ideas,favorites,announcements,polls,votes,media,ideaImages,notices,restrictions,locks,deletions,deletionLocks,roles,roleHistory,audits,incidents};
  };
  const empty=rows=>Object.values(rows).every(list=>list.length===0);
  const asIso=value=>new Date(value).toISOString();
  const pick=(row,keys)=>Object.fromEntries(keys.map(k=>[k,row[k]]));
  const messageFields=['id','sender_id','receiver_id','school_id','listing_id'];
  async function readSnapshot(rows){
   const accounts=rows.profiles.map(x=>pick(x,['issuer','subject','user_id','school_id','role','active']));
   const content={profiles:accounts.map(x=>pick(x,['user_id','school_id'])),
    listings:rows.listings.map(x=>pick(x,['id','user_id','school_id','image_key'])),
    ideas:rows.ideas.map(x=>pick(x,['id','user_id','school_id'])),messages:rows.messages.map(x=>pick(x,messageFields)),pending_messages:rows.pendingMessages.map(x=>pick(x,messageFields)),favorites:rows.favorites.map(x=>pick(x,['user_id','listing_id'])),media:rows.media.map(x=>pick(x,['object_key','user_id'])),idea_images:rows.ideaImages.map(x=>({...pick(x,['idea_id','object_key','user_id','school_id']),image_index:Number(x.image_index)}))};
   const payloads={listings:rows.listings.map(x=>({...pick(x,['id','title','description']),created_at:asIso(x.created_at)})),ideas:rows.ideas.map(x=>({id:x.id,body:x.text,created_at:asIso(x.created_at)})),
    messages:rows.messages.map(x=>({...pick(x,['id','body']),created_at:asIso(x.created_at)})),
    pending_messages:rows.pendingMessages.map(x=>({...pick(x,['id','body']),created_at:asIso(x.created_at)}))};
   const activity={listing_event_fields:rows.listings.map(x=>({...pick(x,['id','is_event','event_date','event_time','event_type']),max_seats:Number(x.max_seats)})),
    event_registrations:rows.registrations.map(x=>({...pick(x,['event_id','user_id','school_id','status']),created_at:asIso(x.created_at)})),
    event_occupancy:rows.occupancies.map(x=>({event_id:x.event_id,taken:Number(x.taken)})),
    announcements:rows.announcements.map(x=>({...pick(x,['announcement_id','school_id','author_id','title','body','kind']),event_starts_at:x.event_starts_at==null?null:asIso(x.event_starts_at),created_at:x.created_at==null?null:asIso(x.created_at),published_at:asIso(x.published_at),expires_at:asIso(x.expires_at)})),
    polls:rows.polls.map(x=>({...pick(x,['poll_id','school_id','author_id','question']),options:JSON.parse(x.options_json),closes_at:asIso(x.closes_at),created_at:asIso(x.created_at)})),
    votes:rows.votes.map(x=>({...pick(x,['poll_id','voter_id','school_id']),choice_index:Number(x.choice_index),created_at:asIso(x.created_at)}))};
   return {snapshot_id:snap.snapshot_id,accounts,content,payloads,activity,objects:await inventory(content.media)};
  }
  const assertMatch=async rows=>{
   assert.deepEqual(rows.deletions.map(x=>[x.request_id,x.school_id,x.requester_id,x.target_id,x.target_role,x.reason_code,x.reason,x.status,x.reviewed_by,x.reviewed_at,x.review_note,asIso(x.created_at)]),
     [[deletion.request_id,deletion.school_id,issuerId,deletion.user_id,'student','other','synthetic:reason',deletion.status,null,null,null,deletion.created_at]],'deletion request mismatch');
   assert.deepEqual(rows.deletionLocks.map(x=>[x.target_id,x.request_id,x.school_id,asIso(x.created_at)]),
     [[deletion.user_id,deletion.request_id,deletion.school_id,deletion.created_at]],'deletion lock mismatch');
   assert.deepEqual(rows.roles.map(x=>[x.issuer,x.subject,x.request_id,x.user_id,x.school_id,x.requested_role,x.status,x.review_started_by,x.review_started_at,x.reviewed_by,x.reviewed_at,x.review_note,asIso(x.created_at)]),
     [['https://synthetic.invalid',role.user_id,role.request_id,role.user_id,role.school_id,role.role,role.status,null,null,null,null,null,role.created_at]],'role request mismatch');
   // Like mapLegacySchoolRoleRequests, submission history is derived from the
   // source request ID, applicant and creation time, without granting a role.
   assert.deepEqual(rows.roleHistory.map(x=>[x.event_id,x.request_id,x.school_id,x.actor_id,x.requested_role,x.action,x.status,x.review_note,asIso(x.created_at)]),
     [[role.request_id,role.request_id,role.school_id,role.user_id,role.role,'submitted','pending',null,role.created_at]],'role history mismatch');
   assert.deepEqual(rows.audits.map(x=>[x.event_id,x.school_id,x.actor_id,x.target_id,x.action,x.previous_role,asIso(x.created_at)]),
     [[audit.audit_id,audit.school_id,audit.actor_id,audit.entity_id,audit.action,'school_admin',audit.created_at]],'admin audit mismatch');
   assert.deepEqual(rows.incidents.map(x=>[x.school_id,x.pair_fingerprint,x.source_kind,x.category,x.incident_id,x.severity,asIso(x.created_at),x.reviewed_at,x.reviewed_by,x.actor_id,x.target_id,x.source_origin,x.evidence_excerpt]),
     [[incident.school_id,'synthetic-restore-fingerprint','message',incident.category,incident.incident_id,incident.level,incident.created_at,null,null,incident.actor_id,null,null,null]],'safety incident mismatch');
   assert.deepEqual(rows.notices.map(x=>[x.user_id,x.notification_key,asIso(x.read_at)]),
     [[notice.user_id,notice.notification_id,notice.created_at]],'notification read marker mismatch');
   assert.deepEqual(rows.restrictions.map(x=>[x.school_id,x.target_id,x.suspension_id,x.target_role,Number(x.duration_hours),x.reason,x.status,x.issued_by,asIso(x.created_at),asIso(x.expires_at),x.lifted_by,x.lifted_at]),
     [[restriction.school_id,restriction.user_id,restriction.suspension_id,'student',24,restriction.reason_code,'active',issuerId,restrictionCreated,restriction.expires_at,null,null]],'restriction mismatch');
   assert.deepEqual(rows.locks.map(x=>[x.target_id,x.school_id,x.suspension_id,asIso(x.created_at)]),
     [[restriction.user_id,restriction.school_id,restriction.suspension_id,restrictionCreated]],'restriction lock mismatch');
   const restored=await readSnapshot(rows);
   const restoredSource={...restored,accounts:restored.accounts.map(({issuer,subject,...row})=>row)};
   const actualState={
    listings:rows.listings.map(x=>pick(x,['id','category','price_text','status','photo_status'])),
    ideas:rows.ideas.map(x=>pick(x,['id','image_status','ai_status','ai_summary','ai_reason','admin_status'])),
    messages:rows.messages.map(x=>pick(x,['id','is_read'])),
    favorites:rows.favorites.map(x=>({...pick(x,['user_id','listing_id']),created_at:asIso(x.created_at)})),
    media:rows.media.map(x=>({...pick(x,['object_key','status','claim_token']),created_at:asIso(x.created_at),claim_until:asIso(x.claim_until)})),
    idea_images:rows.ideaImages.map(x=>({idea_id:x.idea_id,image_index:Number(x.image_index),created_at:asIso(x.created_at)}))
   };
   const actualProfiles=rows.profiles.map(row=>({user_id:row.user_id,first_name:row.first_name??null,last_name:row.last_name??null,class_name:row.class_name??null,city:row.city??null,avatar_url:row.avatar_url??null,person_type:row.person_type,staff_position:row.staff_position??null,staff_verification_status:row.staff_verification_status}));
   const result=verifySyntheticInventoryAcceptance({source:{snapshot:snap,state:storedState,profiles:storedProfiles},target:{snapshot:restored,state:actualState,profiles:actualProfiles},restored:{snapshot:restoredSource,state:actualState,profiles:actualProfiles},inventory:expectedInventory});
   assert.equal(result.ok,true,JSON.stringify(result));
   for(const row of rows.profiles){assert.equal(row.issuer,issuer);assert.equal(row.subject,row.user_id);}
  };
  async function restore(injectFailure=false){
   // Files are a private, local staging area. No database references until all bytes match.
   // This does not imply a distributed transaction with a remote object store.
   await verifyFiles();
   return sql.begin(async tx=>{
    const before=await read(tx);
    if(!empty(before)){
     await assertMatch(before);
     return 'unchanged';
    }
    for(const a of snap.accounts){
     // Reject any cross-school UUID collision even with a different provider key.
     assert.equal((await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${a.user_id} LIMIT 1;`)[0].length,0);
     const detail=profileDetails.get(a.user_id);
     await tx`INSERT INTO fam_user_profiles (issuer,subject,user_id,school_id,role,active,first_name,last_name,class_name,city,avatar_url,person_type,staff_position,staff_verification_status)
       VALUES (${issuer},${a.user_id},${a.user_id},${a.school_id},${a.role},${a.active},
         IF(${detail.first_name===null},NULL,${detail.first_name??''}),
         IF(${detail.last_name===null},NULL,${detail.last_name??''}),
         IF(${detail.class_name===null},NULL,${detail.class_name??''}),
         IF(${detail.city===null},NULL,${detail.city??''}),
         IF(${detail.avatar_url===null},NULL,${detail.avatar_url??''}),
         ${detail.person_type},IF(${detail.staff_position===null},NULL,${detail.staff_position??''}),${detail.staff_verification_status});`;
    }
    await tx`INSERT INTO fam_notification_reads (user_id,notification_key,read_at)
      VALUES (${notice.user_id},${notice.notification_id},Unwrap(CAST(${notice.created_at} AS Timestamp))); `;
    await tx`INSERT INTO fam_account_suspensions
      (school_id,target_id,suspension_id,target_role,duration_hours,reason,status,issued_by,created_at,expires_at,lifted_by,lifted_at)
      VALUES (${restriction.school_id},${restriction.user_id},${restriction.suspension_id},'student',Unwrap(CAST(24 AS Uint32)),${restriction.reason_code},'active',${issuerId},Unwrap(CAST(${restrictionCreated} AS Timestamp)),Unwrap(CAST(${restriction.expires_at} AS Timestamp)),NULL,NULL); `;
    await tx`INSERT INTO fam_account_suspension_open (target_id,school_id,suspension_id,created_at)
      VALUES (${restriction.user_id},${restriction.school_id},${restriction.suspension_id},Unwrap(CAST(${restrictionCreated} AS Timestamp))); `;
    await tx`INSERT INTO fam_account_deletion_requests
      (request_id,school_id,requester_id,target_id,target_role,reason_code,reason,status,reviewed_by,reviewed_at,review_note,created_at)
      VALUES (${deletion.request_id},${deletion.school_id},${issuerId},${deletion.user_id},'student','other','synthetic:reason',${deletion.status},NULL,NULL,NULL,Unwrap(CAST(${deletion.created_at} AS Timestamp))); `;
    await tx`INSERT INTO fam_account_deletion_open (target_id,request_id,school_id,created_at)
      VALUES (${deletion.user_id},${deletion.request_id},${deletion.school_id},Unwrap(CAST(${deletion.created_at} AS Timestamp))); `;
    await tx`INSERT INTO fam_school_role_requests
      (issuer,subject,request_id,user_id,school_id,requested_role,status,review_started_by,review_started_at,reviewed_by,reviewed_at,review_note,created_at)
      VALUES ('https://synthetic.invalid',${role.user_id},${role.request_id},${role.user_id},${role.school_id},${role.role},${role.status},NULL,NULL,NULL,NULL,NULL,Unwrap(CAST(${role.created_at} AS Timestamp))); `;
    await tx`INSERT INTO fam_school_role_request_audit
      (event_id,request_id,school_id,actor_id,requested_role,action,status,review_note,created_at)
      VALUES (${role.request_id},${role.request_id},${role.school_id},${role.user_id},${role.role},'submitted','pending',NULL,Unwrap(CAST(${role.created_at} AS Timestamp))); `;
    await tx`INSERT INTO fam_school_admin_audit (event_id,school_id,actor_id,target_id,action,previous_role,created_at)
      VALUES (${audit.audit_id},${audit.school_id},${audit.actor_id},${audit.entity_id},${audit.action},'school_admin',Unwrap(CAST(${audit.created_at} AS Timestamp))); `;
    await tx`INSERT INTO fam_safety_incidents
      (school_id,pair_fingerprint,source_kind,category,incident_id,severity,created_at,reviewed_at,reviewed_by,actor_id,target_id,source_origin,evidence_excerpt)
      VALUES (${incident.school_id},'synthetic-restore-fingerprint','message',${incident.category},${incident.incident_id},${incident.level},Unwrap(CAST(${incident.created_at} AS Timestamp)),NULL,NULL,${incident.actor_id},NULL,NULL,NULL); `;
    await tx`INSERT INTO fam_listings (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at)
      VALUES (${listing.id},${listing.user_id},${school},${payload.title},${payload.description},${listingState.category},${listingState.price_text},${event.is_event},${event.event_date},${event.event_time},${event.event_type},Unwrap(CAST(${event.max_seats} AS Uint32)),${listing.image_key},${listingState.photo_status},${listingState.status},Unwrap(CAST(${payload.created_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_messages (id,sender_id,receiver_id,school_id,listing_id,body,is_read,created_at)
      VALUES (${approved.id},${approved.sender_id},${approved.receiver_id},${approved.school_id},${approved.listing_id},${approvedPayload.body},${messageState.is_read},Unwrap(CAST(${approvedPayload.created_at} AS Timestamp)));`;
    
    await tx`INSERT INTO fam_pending_messages (id,sender_id,receiver_id,school_id,listing_id,body,created_at)
      VALUES (${pending.id},${pending.sender_id},${pending.receiver_id},${pending.school_id},${pending.listing_id},${pendingPayload.body},Unwrap(CAST(${pendingPayload.created_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_event_registrations (event_id,user_id,school_id,status,created_at)
      VALUES (${reg.event_id},${reg.user_id},${reg.school_id},${reg.status},Unwrap(CAST(${reg.created_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_event_occupancy (event_id,taken) VALUES (${occupancy.event_id},Unwrap(CAST(${occupancy.taken} AS Uint32)));`;
    await tx`INSERT INTO fam_ideas (id,user_id,school_id,text,image_status,ai_status,ai_summary,ai_reason,admin_status,created_at)
      VALUES (${idea.id},${idea.user_id},${idea.school_id},${ideaPayload.body},${ideaState.image_status},${ideaState.ai_status},${ideaState.ai_summary},${ideaState.ai_reason},${ideaState.admin_status},Unwrap(CAST(${ideaPayload.created_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_favorites (user_id,listing_id,created_at)
      VALUES (${favorite.user_id},${favorite.listing_id},Unwrap(CAST(${favoriteState.created_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_school_announcements (announcement_id,school_id,author_id,title,body,kind,event_starts_at,created_at,published_at,expires_at)
      VALUES (${announcement.announcement_id},${announcement.school_id},${announcement.author_id},${announcement.title},${announcement.body},${announcement.kind},CAST(NULL AS Timestamp?),CAST(${announcement.created_at} AS Timestamp?),Unwrap(CAST(${announcement.published_at} AS Timestamp)),Unwrap(CAST(${announcement.expires_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_school_polls (poll_id,school_id,author_id,question,options_json,closes_at,created_at)
      VALUES (${poll.poll_id},${poll.school_id},${poll.author_id},${poll.question},${JSON.stringify(poll.options)},Unwrap(CAST(${poll.closes_at} AS Timestamp)),Unwrap(CAST(${poll.created_at} AS Timestamp)));`;
    await tx`INSERT INTO fam_school_poll_votes (poll_id,voter_id,school_id,choice_index,created_at)
      VALUES (${vote.poll_id},${vote.voter_id},${vote.school_id},Unwrap(CAST(${vote.choice_index} AS Uint32)),Unwrap(CAST(${vote.created_at} AS Timestamp)));`;
    for(const media of snap.content.media){
     const detail=mediaStates.get(media.object_key);
     await tx`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
       VALUES (${media.object_key},${media.user_id},Unwrap(CAST(${detail.created_at} AS Timestamp)),${detail.status},${detail.claim_token},Unwrap(CAST(${detail.claim_until} AS Timestamp)));`;
    }
    for(const image of snap.content.idea_images){
     const detail=imageStates.get(JSON.stringify([image.idea_id,image.image_index]));
     await tx`INSERT INTO fam_idea_images (idea_id,image_index,object_key,user_id,school_id,created_at)
       VALUES (${image.idea_id},Unwrap(CAST(${image.image_index} AS Uint32)),${image.object_key},${image.user_id},${image.school_id},Unwrap(CAST(${detail.created_at} AS Timestamp)));`;
    }
    if(injectFailure)throw Error('synthetic restore interruption');
    await assertMatch(await read(tx));
    return 'restored';
   });
  }
  assert.equal(empty(await read(sql)),true);
  const first=decoded.objects[0],firstPath=join(dir,first.object_key);
  await unlink(firstPath);
  await assert.rejects(()=>restore(),/attachment inventory mismatch/);
  assert.equal(empty(await read(sql)),true,'missing file blocks all database writes');
  await writeFile(firstPath,first.bytes,{mode:0o600,flag:'wx'});
  const corrupted=Buffer.from(first.bytes);corrupted[corrupted.length-1]^=1;
  await writeFile(firstPath,corrupted);
  await assert.rejects(()=>restore(),/ATTACHMENT_BYTES_MISMATCH/);
  assert.equal(empty(await read(sql)),true,'corrupt file blocks all database writes');
  await writeFile(firstPath,first.bytes);
  // SDK wraps a transaction callback failure in Error("Transaction failed.") with its original cause.
  // Verify the exact cause, not merely any rejected transaction.
  await assert.rejects(()=>restore(true),error=>error?.message==='Transaction failed.'&&error.cause?.message==='synthetic restore interruption');
  assert.equal(empty(await read(sql)),true,'interrupted restore must leave all thirteen tables unchanged');
  assert.equal(await restore(),'restored');
  await assertMatch(await read(sql));
  assert.equal(await restore(),'unchanged','exact replay must not duplicate records');
  await sql`UPDATE fam_notification_reads SET read_at=Unwrap(CAST('2026-11-24T13:00:00.000Z' AS Timestamp))
    WHERE user_id=${notice.user_id} AND notification_key=${notice.notification_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/notification read marker mismatch/.test(error.cause.message));
  assert.equal(asIso((await read(sql)).notices[0].read_at),'2026-11-24T13:00:00.000Z','conflicting read marker is not overwritten');
  await sql`UPDATE fam_notification_reads SET read_at=Unwrap(CAST(${notice.created_at} AS Timestamp))
    WHERE user_id=${notice.user_id} AND notification_key=${notice.notification_id};`;
  await sql`UPDATE fam_school_role_requests SET status='approved' WHERE user_id=${role.user_id} AND request_id=${role.request_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/role request mismatch/.test(error.cause.message));
  assert.equal((await read(sql)).roles[0].status,'approved','conflicting role review is not overwritten');
  await sql`UPDATE fam_school_role_requests SET status='pending' WHERE user_id=${role.user_id} AND request_id=${role.request_id};`;
  await sql`UPDATE fam_school_role_request_audit SET actor_id=${issuerId} WHERE event_id=${role.request_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/role history mismatch/.test(error.cause.message));
  assert.equal((await read(sql)).roleHistory[0].actor_id,issuerId,'conflicting role history is not overwritten');
  await sql`UPDATE fam_school_role_request_audit SET actor_id=${role.user_id} WHERE event_id=${role.request_id};`;
  await sql`DELETE FROM fam_account_deletion_open WHERE target_id=${deletion.user_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/deletion lock mismatch/.test(error.cause.message));
  assert.equal((await read(sql)).deletionLocks.length,0,'incomplete deletion state is not silently repaired');
  await sql`INSERT INTO fam_account_deletion_open (target_id,request_id,school_id,created_at)
    VALUES (${deletion.user_id},${deletion.request_id},${deletion.school_id},Unwrap(CAST(${deletion.created_at} AS Timestamp))); `;
  await sql`UPDATE fam_account_suspensions SET status='lifted' WHERE target_id=${restriction.user_id} AND suspension_id=${restriction.suspension_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/restriction mismatch/.test(error.cause.message));
  assert.equal((await read(sql)).restrictions[0].status,'lifted','replay cannot overwrite a conflicting restriction');
  await sql`UPDATE fam_account_suspensions SET status='active' WHERE target_id=${restriction.user_id} AND suspension_id=${restriction.suspension_id};`;
  await assertMatch(await read(sql));
  await sql`UPDATE fam_pending_messages SET body = 'synthetic:changed' WHERE id = ${pending.id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/PAYLOAD_MISMATCH/.test(error.cause.message));
  const altered=await read(sql);
  assert.equal(altered.pendingMessages[0].body,'synthetic:changed','conflicting replay cannot overwrite existing rows');
  assert.equal(altered.messages[0].body,approvedPayload.body);
  await sql`UPDATE fam_pending_messages SET body = ${pendingPayload.body} WHERE id = ${pending.id};`;
  await assertMatch(await read(sql));
  await sql`UPDATE fam_school_poll_votes SET choice_index=Unwrap(CAST(0 AS Uint32)) WHERE poll_id = ${vote.poll_id} AND voter_id = ${vote.voter_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/ACTIVITY_MISMATCH/.test(error.cause.message));
  assert.equal(Number((await read(sql)).votes[0].choice_index),0,'a conflicting vote must not be silently overwritten');
  await sql`UPDATE fam_school_poll_votes SET choice_index=Unwrap(CAST(${vote.choice_index} AS Uint32)) WHERE poll_id = ${vote.poll_id} AND voter_id = ${vote.voter_id};`;
  await assertMatch(await read(sql));
  // Replays must not accept changed object ownership, moderation state, or modified bytes.
  await sql`UPDATE fam_ideas SET image_status = 'approved' WHERE id = ${idea.id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/RECORD_STATE_MISMATCH/.test(error.cause.message));
  assert.equal((await read(sql)).ideas[0].image_status,'approved','replay must not silently overwrite moderation state');
  await sql`UPDATE fam_ideas SET image_status = 'pending' WHERE id = ${idea.id};`;
  await sql`UPDATE fam_messages SET is_read = false WHERE id = ${approved.id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/RECORD_STATE_MISMATCH/.test(error.cause.message));
  assert.equal((await read(sql)).messages[0].is_read,false,'replay cannot overwrite read flags');
  await sql`UPDATE fam_messages SET is_read = ${messageState.is_read} WHERE id = ${approved.id};`;
  await writeFile(firstPath,corrupted);
  await assert.rejects(()=>restore(),/ATTACHMENT_BYTES_MISMATCH/);
  assert.equal((await read(sql)).media.length,3);
  await writeFile(firstPath,first.bytes);
  await assertMatch(await read(sql));
  const staff=storedProfiles.find(row=>row.person_type==='school_staff');
  await sql`UPDATE fam_user_profiles SET staff_verification_status = 'approved' WHERE issuer = ${issuer} AND subject = ${staff.user_id};`;
  await assert.rejects(()=>restore(),error=>error?.message==='Transaction failed.'&&error.cause?.code==='ERR_ASSERTION'&&/PROFILE_DETAILS_MISMATCH/.test(error.cause.message));
  assert.equal((await read(sql)).profiles.find(row=>row.user_id===staff.user_id).staff_verification_status,'approved');
  await sql`UPDATE fam_user_profiles SET staff_verification_status = ${staff.staff_verification_status} WHERE issuer = ${issuer} AND subject = ${staff.user_id};`;
  await assertMatch(await read(sql));
  console.log('YDB_SYNTHETIC_PROFILE_DETAILS_RESTORE_PASS: student, staff, parent, exact nullable fields, staff review replay refusal');
  console.log('YDB_SYNTHETIC_RESTORE_PASS: thirteen actual tables, atomic local file staging cleanup after interruption, byte reconciliation, missing and corrupt object rejection, atomic DB rollback, replay and moderation conflict refusal');
 }finally{try{if(dir)await rm(dir,{recursive:true,force:true});}finally{await driver.close();}}
}
await run();
