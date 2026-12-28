import { syntheticCatalogPlan } from './synthetic-linked-rehearsal.mjs';
import { toYdbSubmissionQuotaTimestamp } from './submission-quota-ydb-import.mjs';
import { toLegacyEventListingImportPlan } from './legacy-event-migration.mjs';

const fail=code=>({ok:false,code,live_cutover_authorized:false});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const key=(row,fields)=>fields.map(field=>row?.[field]);
const validKey=(field,value)=>{
  if(field==='image_index')return Number.isSafeInteger(value)&&value>=0&&value<3;
  if(typeof value!=='string'||!value||value.length>210)return false;
  if(field==='issuer')return value==='https://login.yandex.ru';
  if(field==='subject')return /^\d{1,40}$/.test(value);
  if(field==='notification_key'||field==='school_id')return true;
  if(field==='report_date')return /^\d{4}-\d{2}-\d{2}$/.test(value);
  if(field==='source_id')return /^[1-9][0-9]{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
  if(field==='action')return ['listing','idea','message'].includes(value);
  if(field==='window_us')return /^\d{1,20}$/.test(value);
  if(field==='object_key')return /^[^\u0000-\u001f\u007f]{1,210}$/u.test(value);
  if(field==='pair_fingerprint')return /^[a-f0-9]{64}$/.test(value);
  if(field==='source_kind'||field==='category')return /^[a-z_]{1,64}$/.test(value);
  if(field==='suspension_event_id')return /^legacy:[0-9a-f-]{36}:(issued|lifted)$/i.test(value);
  return uuid.test(value);
};

// Full synthetic recovery must not adopt a database containing unrelated
// content. Partial expected sets are allowed before a resumable restore.
export async function checkSyntheticContentInventory(sql,plans,{complete=false}={}) {
  if(typeof sql!=='function'||!Array.isArray(plans)||typeof complete!=='boolean')
    return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');
  const listing=syntheticCatalogPlan(plans,'listings');
  // The validated no-media mapping omits listing_media entirely.
  const listingMedia=listing?.code==='LISTING_MAPPING_READY'&&listing.listing_media===undefined
    ?[]:listing?.listing_media;
  const events=syntheticCatalogPlan(plans,'legacy_events');
  const favorites=syntheticCatalogPlan(plans,'favorites');
  const messages=syntheticCatalogPlan(plans,'messages');
  const notices=syntheticCatalogPlan(plans,'notification_reads');
  const pulse=syntheticCatalogPlan(plans,'school_pulse');
  const feedback=syntheticCatalogPlan(plans,'feedback');
  const roles=syntheticCatalogPlan(plans,'school_role_requests');
  const registrations=syntheticCatalogPlan(plans,'event_registrations');
  const ideas=syntheticCatalogPlan(plans,'ideas');
  const suspensions=syntheticCatalogPlan(plans,'suspensions');
  const safety=syntheticCatalogPlan(plans,'safety_incidents');
  const adminAudit=syntheticCatalogPlan(plans,'school_admin_audit');
  const deletions=syntheticCatalogPlan(plans,'account_deletion_requests');
  const schools=syntheticCatalogPlan(plans,'school_catalog');
  const ideasByAgent=syntheticCatalogPlan(plans,'agent_ideas');
  const schoolReports=syntheticCatalogPlan(plans,'school_agent_reports');
  const dailyReports=syntheticCatalogPlan(plans,'agent_daily_reports');
  const archive=syntheticCatalogPlan(plans,'agent_event_archive');
  const profiles=syntheticCatalogPlan(plans,'legacy_profiles');
  const quotas=syntheticCatalogPlan(plans,'submission_quotas');
  const avatars=syntheticCatalogPlan(plans,'profile_avatars');
  const avatarQueue=syntheticCatalogPlan(plans,'avatar_review_queue');
  if(![listing?.listings,events?.rows,favorites?.rows,messages?.rows,notices?.rows,
    pulse?.announcements,pulse?.polls,pulse?.votes,feedback?.rows,roles?.requests,roles?.history,
    registrations?.rows,registrations?.occupancy?.rows,ideas?.content?.ideas,ideas?.media?.idea_images,
    suspensions?.rows,suspensions?.open,suspensions?.audit_events,safety?.rows,adminAudit?.rows,
    deletions?.rows,deletions?.open,schools?.rows,ideasByAgent?.rows,schoolReports?.reports,
    dailyReports?.reports,archive?.rows,profiles?.stage_snapshots,quotas?.rows,
    listingMedia,ideas?.media?.pending_media,avatars?.rows,avatarQueue?.rows].every(Array.isArray))
    return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');
  let quotaKeys,eventMedia;
  try{
    const eventPlan=toLegacyEventListingImportPlan(events.review_plan);
    if(!eventPlan.ok)return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');
    eventMedia=eventPlan.listing_media??[];
    quotaKeys=quotas.rows.map(row=>{
      const stamp=toYdbSubmissionQuotaTimestamp(row.window_start);
      const micros=BigInt(Date.parse(stamp))*1000n+BigInt(stamp.slice(23,26));
      return {user_id:row.user_id,action:row.action,window_us:String(micros)};
    });
  }catch{return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');}
  const avatarIds=[...avatars.rows.map(row=>({id:row.review_id})),...avatarQueue.rows.map(row=>({id:row.id}))];
  const mediaKeys=[
    ...listingMedia.map(row=>({object_key:row.image_key})),
    ...eventMedia.map(row=>({object_key:row.image_key})),
    ...ideas.media.pending_media,
    ...avatars.rows.map(row=>({object_key:row.image_key})),
    ...avatarQueue.rows.map(row=>({object_key:row.image_key})),
  ];
  const scopes=[
    [[...listing.listings,...events.rows],['id'],20000],
    [favorites.rows,['user_id','listing_id'],10000],
    [messages.rows,['id'],10000],
    [notices.rows,['user_id','notification_key'],10000],
    [pulse.announcements,['announcement_id'],10000],
    [pulse.polls,['poll_id'],10000],
    [pulse.votes,['poll_id','voter_id'],10000],
    [feedback.rows,['id'],10000],
    [roles.requests,['issuer','subject'],10000],
    [roles.history,['event_id'],30000],
    [registrations.rows,['event_id','user_id'],10000],
    [registrations.occupancy.rows,['event_id'],10000],
    [ideas.content.ideas,['id'],10000],
    [ideas.media.idea_images,['idea_id','image_index'],30000],
    [suspensions.rows,['target_id','suspension_id'],10000],
    [suspensions.open,['target_id'],10000],
    [suspensions.audit_events.map(row=>({suspension_event_id:row.event_id})),['suspension_event_id'],20000],
    [safety.rows,['school_id','pair_fingerprint','source_kind','category','incident_id'],10000],
    [adminAudit.rows,['event_id'],10000],
    [deletions.rows,['request_id'],10000],
    [deletions.open,['target_id'],10000],
    [schools.rows.map(row=>({school_id:row.id})),['school_id'],10000],
    [schools.rows.map(row=>({school_id:row.id})),['school_id'],10000],
    [ideasByAgent.rows,['id'],10000],
    [schoolReports.reports,['school_id','report_date'],10000],
    [dailyReports.reports,['report_date'],10000],
    [archive.rows,['source_id'],10000],
    [profiles.stage_snapshots.map(row=>({user_id:row?.profile?.id})),['user_id'],10000],
    [quotaKeys,['user_id','action','window_us'],10000],
    [avatarIds,['id'],20000],
    [mediaKeys,['object_key'],60000],
    [[],['requester_key'],10000],
  ];
  const expected=[];
  for(const [items,fields,max] of scopes){
    if(items.length>max)return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');
    const keys=new Set();
    for(const row of items){
      const values=key(row,fields);
      if(values.some((v,i)=>!validKey(fields[i],v)))return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');
      const encoded=JSON.stringify(values);
      if(keys.has(encoded))return fail('INVALID_SYNTHETIC_CONTENT_SCOPE');
      keys.add(encoded);
    }
    expected.push(keys);
  }
  try{
    const actual=[
      (await sql`SELECT id FROM fam_listings LIMIT 20001;`)[0],
      (await sql`SELECT user_id,listing_id FROM fam_favorites LIMIT 10001;`)[0],
      (await sql`SELECT id FROM fam_messages LIMIT 10001;`)[0],
      (await sql`SELECT user_id,notification_key FROM fam_notification_reads LIMIT 10001;`)[0],
      (await sql`SELECT announcement_id FROM fam_school_announcements LIMIT 10001;`)[0],
      (await sql`SELECT poll_id FROM fam_school_polls LIMIT 10001;`)[0],
      (await sql`SELECT poll_id,voter_id FROM fam_school_poll_votes LIMIT 10001;`)[0],
      (await sql`SELECT id FROM fam_feedbacks LIMIT 10001;`)[0],
      (await sql`SELECT issuer,subject FROM fam_school_role_requests LIMIT 10001;`)[0],
      (await sql`SELECT event_id FROM fam_school_role_request_audit LIMIT 30001;`)[0],
      (await sql`SELECT event_id,user_id FROM fam_event_registrations LIMIT 10001;`)[0],
      (await sql`SELECT event_id FROM fam_event_occupancy LIMIT 10001;`)[0],
      (await sql`SELECT id FROM fam_ideas LIMIT 10001;`)[0],
      (await sql`SELECT idea_id,image_index FROM fam_idea_images LIMIT 30001;`)[0],
      (await sql`SELECT target_id,suspension_id FROM fam_account_suspensions LIMIT 10001;`)[0],
      (await sql`SELECT target_id FROM fam_account_suspension_open LIMIT 10001;`)[0],
      (await sql`SELECT event_id AS suspension_event_id FROM fam_account_suspension_audit LIMIT 20001;`)[0],
      (await sql`SELECT school_id,pair_fingerprint,source_kind,category,incident_id FROM fam_safety_incidents LIMIT 10001;`)[0],
      (await sql`SELECT event_id FROM fam_school_admin_audit LIMIT 10001;`)[0],
      (await sql`SELECT request_id FROM fam_account_deletion_requests LIMIT 10001;`)[0],
      (await sql`SELECT target_id FROM fam_account_deletion_open LIMIT 10001;`)[0],
      (await sql`SELECT id AS school_id FROM fam_schools LIMIT 10001;`)[0],
      (await sql`SELECT school_id FROM fam_school_bootstrap_seals LIMIT 10001;`)[0],
      (await sql`SELECT id FROM fam_agent_ideas LIMIT 10001;`)[0],
      (await sql`SELECT school_id,report_date FROM fam_agent_school_daily_reports LIMIT 10001;`)[0],
      (await sql`SELECT report_date FROM fam_agent_daily_reports LIMIT 10001;`)[0],
      (await sql`SELECT source_id FROM fam_legacy_agent_event_archive LIMIT 10001;`)[0],
      (await sql`SELECT user_id FROM fam_legacy_migration_profiles LIMIT 10001;`)[0],
      (await sql`SELECT user_id,action,CAST(CAST(window_start AS Uint64) AS Utf8) AS window_us
        FROM fam_submission_quotas LIMIT 10001;`)[0],
      (await sql`SELECT id FROM fam_avatar_reviews LIMIT 20001;`)[0],
      (await sql`SELECT object_key FROM fam_pending_media LIMIT 60001;`)[0],
      (await sql`SELECT requester_key FROM fam_account_recovery_requests LIMIT 10001;`)[0],
    ];
    for(let i=0;i<actual.length;i++){
      if(!Array.isArray(actual[i])||actual[i].length>expected[i].size)
        return fail('SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
      const remaining=new Set(expected[i]),fields=scopes[i][1];
      for(const row of actual[i]){
        if(!row||Object.keys(row).length!==fields.length||!remaining.delete(JSON.stringify(key(row,fields))))
          return fail('SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
      }
      if(complete&&remaining.size)return fail('SYNTHETIC_CONTENT_INVENTORY_INCOMPLETE');
    }
    return {ok:true,live_cutover_authorized:false};
  }catch{return fail('SYNTHETIC_CONTENT_INVENTORY_READ_FAILED');}
}
