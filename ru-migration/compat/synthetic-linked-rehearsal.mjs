import {linkedPlanDigest,encodeLinkedBackup} from './linked-backup-json.mjs';
import { supportsLinkedRowBatches, importLinkedRowBatches, importLinkedListingBatches, importLinkedIdeaBatches } from './linked-row-batches.mjs';
import {createSubmissionQuotaYdbImporter} from './submission-quota-ydb-import.mjs';
import {createAgentIdeaYdbImporter} from './agent-idea-ydb-import.mjs';
import {createSchoolAgentReportYdbImporter} from './school-agent-report-ydb-import.mjs';
import {createHash,timingSafeEqual} from 'node:crypto';
import {createListingYdbImporter} from './listing-ydb-import.mjs';
import {createFavoriteYdbImporter} from './favorite-ydb-import.mjs';
import {createMessageYdbImporter} from './message-ydb-import.mjs';
import {createNotificationReadYdbImporter} from './notification-read-ydb-import.mjs';
import {createIdeaYdbImporter} from './idea-ydb-import.mjs';
import {createSchoolPulseYdbImporter} from './school-pulse-ydb-import.mjs';
import {createLinkedEventRegistrationImporter} from './linked-event-registration-import.mjs';
import {createFeedbackYdbImporter} from './feedback-ydb-import.mjs';
import {createSchoolRoleRequestYdbImporter} from './school-role-request-ydb-import.mjs';
import {createSuspensionYdbImporter} from './suspension-ydb-import.mjs';
import {createSafetyIncidentYdbImporter} from './safety-incident-ydb-import.mjs';
import {createAccountDeletionRequestYdbImporter} from './account-deletion-request-ydb-import.mjs';
import {createAgentDailyReportYdbImporter} from './agent-daily-report-ydb-import.mjs';
import {createSchoolCatalogYdbImporter} from './school-catalog-ydb-import.mjs';
import {createYdbAgentEventArchiveWriter} from './legacy-agent-event-archive.mjs';
import {createLegacyProfileStageRepository,stageLegacyProfileExport} from './synthetic-profile-stage-ydb.mjs';
import {createProfileAvatarYdbImporter,prepareProfileAvatarYdbImportPlan} from './profile-avatar-ydb-import.mjs';
import {createAvatarReviewYdbImporter,prepareAvatarReviewImportPlan} from './avatar-review-ydb-import.mjs';
import {createLinkedIdeaQueueVerifier} from './linked-idea-queue.mjs';
import {createLinkedLegacyEventImporter} from './linked-legacy-events.mjs';
import {createLinkedDispositionVerifier} from './linked-dispositions.mjs';
import {createSchoolAdminAuditYdbImporter} from './school-admin-audit-ydb-import.mjs';

// Disposable synthetic rehearsals only. Checkpoints contain hashes, never content.
// Importers commit independently. A crash before the checkpoint is recovered by
// their exact idempotent replay. Completed steps must still exist and match.
const steps=[
  {name:'listings',rows:'listings',factory(sql,plan,plans,{mediaStore}){
    const importer=createListingYdbImporter(sql);
    return {async importBatch(batch){
      if(!await verifyPrivateObjects(batch.listing_media??[],item=>item.image_key,mediaStore))
        return {ok:false,code:'LINKED_LISTING_MEDIA_INTEGRITY_MISMATCH'};
      return importer.importBatch(batch);
    }};
  }},
  {name:'favorites',factory:createFavoriteYdbImporter,rows:'rows'},
  {name:'messages',factory:createMessageYdbImporter,rows:'rows'},
  {name:'notification_reads',factory:createNotificationReadYdbImporter,rows:'rows'},
  {name:'event_registrations',factory(sql,plan,plans,{runId}){
    return createLinkedEventRegistrationImporter(sql,{runId});
  },rows:'rows'},
  {name:'school_pulse',factory(sql,plan){
    const schoolIds=new Set([...plan.announcements,...plan.polls,...plan.votes].map(row=>row.school_id));
    const importer=createSchoolPulseYdbImporter(sql,{schoolIds});
    return {async importBatch(batch){
      const result=await importer.importBatch(batch);
      if(!result.ok)return result;
      const sum=value=>Object.values(value).reduce((a,b)=>a+b,0);
      return {ok:true,inserted:sum(result.inserted),unchanged:sum(result.unchanged)};
    }};
  },rows:'announcements'},
  {name:'ideas',factory(sql,plan,plans,{mediaStore}){
    const importer=createIdeaYdbImporter(sql);
    return {async importBatch(plan){
      if(!await verifyPrivateObjects(plan.media.image_integrity,item=>item.object_key,mediaStore))
        return {ok:false,code:'LINKED_IDEA_MEDIA_INTEGRITY_MISMATCH'};
      return importer.importBatch(plan.content,plan.media);
    }};
  },rows:'ideas'},
  {name:'feedback',factory:createFeedbackYdbImporter,rows:'rows'},
  {name:'school_role_requests',factory(sql){
    const importer=createSchoolRoleRequestYdbImporter(sql);
    return {async importBatch(plan){
      const result=await importer.importBatch(plan);
      if(!result.ok)return result;
      return {ok:true,inserted:result.requests_inserted+result.history_inserted,
        unchanged:result.requests_unchanged+result.history_unchanged};
    }};
  },rows:'requests'},
  {name:'suspensions',factory(sql){
    const importer=createSuspensionYdbImporter(sql);
    return {async importBatch(plan){
      const result=await importer.importBatch(plan);
      if(!result.ok)return result;
      return {ok:true,inserted:result.inserted+result.open_inserted+result.audit_inserted,
        unchanged:result.unchanged+result.open_unchanged+result.audit_unchanged};
    }};
  },rows:'rows'},
  {name:'safety_incidents',factory:createSafetyIncidentYdbImporter,rows:'rows'},
  {name:'school_admin_audit',factory:createSchoolAdminAuditYdbImporter,rows:'rows'},
  {name:'agent_ideas',factory(sql){
    const importer=createAgentIdeaYdbImporter(sql);
    return {importBatch:plan=>importer.importBatch(plan)};
  },rows:'rows'},
  {name:'school_agent_reports',factory(sql){
    const importer=createSchoolAgentReportYdbImporter(sql);
    return {async importBatch(plan){
      const result=await importer.importBatch(plan);
      return result;
    }};
  },rows:'reports'},
  {name:'account_deletion_requests',factory(sql){
    const importer=createAccountDeletionRequestYdbImporter(sql);
    return {async importBatch(plan){
      const result=await importer.importBatch(plan);
      if(!result.ok)return result;
      return {ok:true,inserted:result.inserted+result.open_inserted,
        unchanged:result.unchanged+result.open_unchanged};
    }};
  },rows:'rows'},
  {name:'submission_quotas',factory:createSubmissionQuotaYdbImporter,rows:'rows'},
  {name:'agent_daily_reports',factory:createAgentDailyReportYdbImporter,rows:'reports'},
  {name:'school_catalog',factory:createSchoolCatalogYdbImporter,rows:'rows'},
  {name:'agent_event_archive',factory:sql=>createYdbAgentEventArchiveWriter(sql,{requireCompleteTarget:true}),rows:'rows'},
  {name:'legacy_profiles',rows:'stage_snapshots',factory(sql,plan,plans){
    const schoolIds=linkedPlan(plans,'school_catalog').rows.map(row=>row.id);
    const repository=createLegacyProfileStageRepository(sql,{schoolIds});
    return {importBatch:exported=>stageLegacyProfileExport({exported,repository,schoolIds})};
  }},
  {name:'profile_avatars',rows:'rows',factory(sql,plan,plans,{mediaStore}){
    const profile=linkedPlan(plans,'legacy_profiles');
    const prepared=prepareProfileAvatarYdbImportPlan(profile);
    if(plan.code!=='PROFILE_AVATAR_LINKED_PLAN'||plan.profile_manifest_sha256!==profile.stage_manifest_sha256
      ||!prepared.ok||plan.media_manifest_sha256!==profile.avatar_media_manifest_sha256||hash(plan.rows)!==plan.media_manifest_sha256)
      throw Error('profile avatar manifest mismatch');
    // The exported objects already exist. A failed record import must preserve
    // them for recovery, including when restoring into another database.
    const store={async get(key){
      if(typeof mediaStore?.get!=='function')throw Error('private media required');
      return mediaStore.get(key);
    },async delete(){throw Error('linked rehearsal cannot delete staged media');}};
    const importer=createProfileAvatarYdbImporter(sql,{mediaStore:store});
    return {importBatch:()=>importer.importBatch(profile)};
  }},
  {name:'avatar_review_queue',rows:'rows',factory(sql,plan,plans,{mediaStore}){
    const exported=plan.exported;
    if(plan.code!=='AVATAR_QUEUE_LINKED_PLAN'||exported?.ok!==true||exported.live_import_authorized!==false)
      throw Error('invalid avatar queue export');
    if(exported.code==='AVATAR_QUEUE_EMPTY_REVIEWED'){
      if(exported.disposition!=='no_rows_verified'||!/^[a-f0-9]{64}$/.test(exported.source_digest)
        ||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(exported.reviewed_by)
        ||plan.rows.length)throw Error('invalid empty avatar queue');
      return {async importBatch(){return {ok:true,inserted:0,unchanged:0};}};
    }
    if(exported.code!=='AVATAR_QUEUE_SOURCE_EXPORTED'||!prepareAvatarReviewImportPlan(exported.mapping).ok
      ||hash(plan.rows)!==hash(exported.mapping.reviews))throw Error('invalid avatar queue mapping');
    const importer=createAvatarReviewYdbImporter(sql,{mediaStore:{async delete(){throw Error('linked rehearsal cannot delete staged media');}}});
    return {async importBatch(){
      for(const item of exported.mapping.integrity){
        const bytes=await mediaStore?.get?.(item.image_key);
        if(!Buffer.isBuffer(bytes)||bytes.length!==item.byte_length
          ||createHash('sha256').update(bytes).digest('hex')!==item.target_sha256)
          return {ok:false,code:'AVATAR_QUEUE_MEDIA_INTEGRITY_MISMATCH'};
      }
      return importer.importBatch(exported.mapping);
    }};
  }},
  {name:'idea_review_queue',rows:'rows',factory(sql,plan,plans){
    return createLinkedIdeaQueueVerifier(sql,linkedPlan(plans,'ideas'));
  }},
  {name:'legacy_events',rows:'rows',factory(sql,plan,plans,{mediaStore}){
    return createLinkedLegacyEventImporter(sql,linkedPlan(plans,'listings').listings,mediaStore);
  }},
  {name:'reviewed_dispositions',rows:'rows',factory(sql,plan,plans,{runId}){
    return createLinkedDispositionVerifier(sql,{runId});
  }},
];
const fail=code=>({ok:false,code,live_cutover_authorized:false});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Object copies are staged separately. Verify bytes on initial import and on
// every checkpoint replay, so a valid database link cannot hide lost media.
async function verifyPrivateObjects(items,keyOf,store){
  try{
    if(!Array.isArray(items))return false;
    for(const item of items){
      const bytes=await store?.get?.(keyOf(item));
      if(!Buffer.isBuffer(bytes)||bytes.length!==item.byte_length
        ||createHash('sha256').update(bytes).digest('hex')!==item.target_sha256)return false;
    }
    return true;
  }catch{return false;}
}
// Empty source batches are accepted only when the domain importer validates
// their shape and explicitly reports its own EMPTY result.
const emptyCodes=['EMPTY_LISTING_IMPORT','EMPTY_FAVORITE_IMPORT','EMPTY_MESSAGE_IMPORT',
  'EMPTY_NOTIFICATION_READ_IMPORT','EMPTY_EVENT_REGISTRATION_IMPORT','EMPTY_SCHOOL_PULSE_IMPORT',
  'EMPTY_IDEA_IMPORT','EMPTY_FEEDBACK_IMPORT','EMPTY_SCHOOL_ROLE_REQUEST_IMPORT',
  null,null,'EMPTY_SCHOOL_ADMIN_AUDIT_IMPORT',null,null,null,'EMPTY_AGENT_DAILY_REPORT_IMPORT','EMPTY_SCHOOL_CATALOG_IMPORT'];
const isValidatedEmpty=(i,result,plan)=>Boolean(emptyCodes[i]&&result?.code===emptyCodes[i]
  && (i===6?plan.content.ideas.length===0&&plan.media.idea_images.length===0
    :i===5?plan.announcements.length+plan.polls.length+plan.votes.length===0
    :i===4?plan.rows.length+plan.occupancy.rows.length===0
    :i===8?plan.requests.length+plan.history.length===0:plan[steps[i].rows].length===0));
export const SYNTHETIC_CATALOG_STEP_COUNT = steps.length;
export const SYNTHETIC_CATALOG_STEP_NAMES = Object.freeze(steps.map(step => step.name));
// Domain rehearsals may use a valid prefix of the catalog.
function linkedPlan(plans, name) {
  const index = SYNTHETIC_CATALOG_STEP_NAMES.indexOf(name);
  if (!Array.isArray(plans) || index < 0 || index >= plans.length || !plans[index])
    throw new Error('LINKED_CATALOG_DEPENDENCY_MISSING');
  return plans[index];
}
// Archive consumers must use the same named catalog as the importer. A new
// step must never silently select a different plan in a backup.
export function syntheticCatalogPlan(plans, name) {
  if (!Array.isArray(plans) || plans.length !== SYNTHETIC_CATALOG_STEP_COUNT) return undefined;
  const index = SYNTHETIC_CATALOG_STEP_NAMES.indexOf(name);
  return index < 0 ? undefined : plans[index];
}
const planDigest=plans=>linkedPlanDigest(steps.slice(0,plans.length).map(x=>x.name),plans);
const rows=result=>{if(!Array.isArray(result?.[0]))throw Error('invalid query result');return result[0];};

// Completed checkpoints may only be verified. Importers normally repair missing
// auxiliary rows, which would conceal target loss during recovery.
function readOnlyReplayClient(sql) {
  const guard = query => (strings, ...values) => {
    if (!Array.isArray(strings) || !/^\s*SELECT\b/i.test(strings[0]))
      throw Error('LINKED_REPLAY_WRITE_FORBIDDEN');
    return query(strings, ...values);
  };
  const read = guard(sql);
  read.begin = callback => sql.begin(tx => callback(guard(tx)));
  return read;
}

// This dedicated synthetic archive must match the reviewed snapshot exactly.
export async function verifySyntheticAgentArchiveInventory(sql,plan){
  if(!Array.isArray(plan?.rows)||plan.rows.length>10000)return false;
  const all=rows(await sql`SELECT source_id FROM fam_legacy_agent_event_archive LIMIT 10001;`);
  const expected=new Set(plan.rows.map(row=>row.source_id));
  return expected.size===plan.rows.length&&all.length===expected.size
    &&all.every(row=>expected.delete(row.source_id))&&expected.size===0;
}

async function targetExists(sql,index,plan,runId){
  if(index===24){
    const found=rows(await sql`SELECT source_table FROM fam_linked_rehearsal_dispositions WHERE run_id=${runId} LIMIT 10;`);
    return found.length===plan.rows.length&&new Set(found.map(row=>row.source_table)).size===plan.rows.length
      &&plan.rows.every(row=>found.some(item=>item.source_table===row.source_table));
  }
  if(index===23){
    for(const row of plan.rows)
      if(rows(await sql`SELECT id FROM fam_listings WHERE id=${row.id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  // This step has no target queue table. Its verifier checks the linked
  // idea/image records without replaying historical worker state.
  if(index===22)return true;
  if(index===21){
    for(const row of plan.rows){
      if(rows(await sql`SELECT id FROM fam_avatar_reviews WHERE id=${row.id} LIMIT 2;`).length!==1
        ||rows(await sql`SELECT object_key FROM fam_pending_media WHERE object_key=${row.image_key} LIMIT 2;`).length!==1)return false;
    }
    return true;
  }
  if(index===20){
    for(const row of plan.rows){
      if(rows(await sql`SELECT id FROM fam_avatar_reviews WHERE id=${row.review_id} LIMIT 2;`).length!==1
        ||rows(await sql`SELECT object_key FROM fam_pending_media WHERE object_key=${row.image_key} LIMIT 2;`).length!==1)return false;
    }
    return true;
  }
  if(index===19){
    for(const entry of plan.stage_snapshots)
      if(rows(await sql`SELECT user_id FROM fam_legacy_migration_profiles WHERE user_id=${entry.profile.id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===18)return verifySyntheticAgentArchiveInventory(sql,plan);
  if(index===17){
    const all=rows(await sql`SELECT id FROM fam_schools LIMIT 10001;`);
    const expected=new Set(plan.rows.map(row=>row.id));
    if(all.length!==expected.size||all.some(row=>!expected.delete(row.id))||expected.size)return false;
    for(const row of plan.rows){
      if(rows(await sql`SELECT id FROM fam_schools WHERE id=${row.id} LIMIT 2;`).length!==1
        ||rows(await sql`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id=${row.id} LIMIT 2;`).length!==1)return false;
    }
    return true;
  }
  if(index===16){
    for(const row of plan.reports)
      if(rows(await sql`SELECT report_date FROM fam_agent_daily_reports WHERE report_date=${row.report_date} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===15){
    for(const row of plan.rows)
      if(rows(await sql`SELECT user_id FROM fam_submission_quotas WHERE user_id=${row.user_id} AND action=${row.action} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===14){
    for(const row of plan.rows)
      if(rows(await sql`SELECT request_id FROM fam_account_deletion_requests WHERE request_id=${row.request_id} LIMIT 2;`).length!==1)return false;
    for(const row of plan.open)
      if(rows(await sql`SELECT target_id FROM fam_account_deletion_open WHERE target_id=${row.target_id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===12){
    for(const row of plan.rows)
      if(rows(await sql`SELECT id FROM fam_agent_ideas WHERE id=${row.id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===13){
    for(const row of plan.reports)
      if(rows(await sql`SELECT report_date FROM fam_agent_school_daily_reports WHERE school_id=${row.school_id} AND report_date=${row.report_date} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===10){
    for(const row of plan.rows)
      if(rows(await sql`SELECT incident_id FROM fam_safety_incidents WHERE school_id=${row.school_id}
        AND pair_fingerprint=${row.pair_fingerprint} AND source_kind=${row.source_kind}
        AND category=${row.category} AND incident_id=${row.incident_id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===11){
    for(const row of plan.rows)
      if(rows(await sql`SELECT event_id FROM fam_school_admin_audit WHERE event_id=${row.event_id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===9){
    for(const row of plan.rows)
      if(rows(await sql`SELECT suspension_id FROM fam_account_suspensions WHERE target_id=${row.target_id} AND suspension_id=${row.suspension_id} LIMIT 2;`).length!==1)return false;
    for(const row of plan.open)
      if(rows(await sql`SELECT target_id FROM fam_account_suspension_open WHERE target_id=${row.target_id} LIMIT 2;`).length!==1)return false;
    for(const row of plan.audit_events)
      if(rows(await sql`SELECT event_id FROM fam_account_suspension_audit WHERE event_id=${row.event_id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===8){
    for(const row of plan.requests)
      if(rows(await sql`SELECT request_id FROM fam_school_role_requests WHERE issuer=${row.issuer} AND subject=${row.subject} LIMIT 2;`).length!==1)return false;
    for(const row of plan.history)
      if(rows(await sql`SELECT event_id FROM fam_school_role_request_audit WHERE event_id=${row.event_id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===7){
    for(const row of plan.rows)
      if(rows(await sql`SELECT id FROM fam_feedbacks WHERE id=${row.id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===6){
    for(const row of plan.content.ideas)
      if(rows(await sql`SELECT id FROM fam_ideas WHERE id=${row.id} LIMIT 2;`).length!==1)return false;
    for(const row of plan.media.idea_images)
      if(rows(await sql`SELECT object_key FROM fam_idea_images WHERE idea_id=${row.idea_id} AND image_index=Unwrap(CAST(${row.image_index} AS Uint32)) LIMIT 2;`).length!==1)return false;
    return true;
  }
  if(index===5){
    for(const row of plan.announcements)
      if(rows(await sql`SELECT announcement_id FROM fam_school_announcements WHERE announcement_id=${row.announcement_id} LIMIT 2;`).length!==1)return false;
    for(const row of plan.polls)
      if(rows(await sql`SELECT poll_id FROM fam_school_polls WHERE poll_id=${row.poll_id} LIMIT 2;`).length!==1)return false;
    for(const row of plan.votes)
      if(rows(await sql`SELECT voter_id FROM fam_school_poll_votes WHERE poll_id=${row.poll_id} AND voter_id=${row.voter_id} LIMIT 2;`).length!==1)return false;
    return true;
  }
  for(const row of plan[steps[index].rows]){
    let found;
    if(index===0)found=rows(await sql`SELECT id FROM fam_listings WHERE id=${row.id} LIMIT 2;`);
    else if(index===1)found=rows(await sql`SELECT user_id FROM fam_favorites
      WHERE user_id=${row.user_id} AND listing_id=${row.listing_id} LIMIT 2;`);
    else if(index===2)found=rows(await sql`SELECT id FROM fam_messages WHERE id=${row.id} LIMIT 2;`);
    else if(index===3)found=rows(await sql`SELECT user_id FROM fam_notification_reads
      WHERE user_id=${row.user_id} AND notification_key=${row.notification_key} LIMIT 2;`);
    else found=rows(await sql`SELECT user_id FROM fam_event_registrations
      WHERE event_id=${row.event_id} AND user_id=${row.user_id} LIMIT 2;`);
    if(found.length!==1)return false;
  }
  return true;
}

export async function rehearseSyntheticLinkedMigration({sql,runId,plans,mediaStore,beforeImport=async()=>{},afterImport=async()=>{}}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof runId!=='string'
    ||!/^synthetic-linked-[a-z0-9-]{8,80}$/.test(runId)||!Array.isArray(plans)||![16,17,18,19,20,21,22,23,24,steps.length].includes(plans.length)
    ||typeof beforeImport!=='function'||typeof afterImport!=='function'||plans.some((p,i)=>p?.ok!==true||p.live_import_authorized!==false
      ||i!==6&&(!Array.isArray(p[steps[i].rows])||p[steps[i].rows].length>(i===22?30000:supportsLinkedRowBatches(steps[i].name)||i===0||i===4||i===5||i===8||i===12||i===13||i===14||i===15||i>=16?10000:500))
      ||i===6&&(!Array.isArray(p.content?.ideas)||p.content.ideas.length>10000
        ||!Array.isArray(p.media?.idea_images))
      ||i===5&&(!Array.isArray(p.polls)||!Array.isArray(p.votes)||p.polls.length>10000||p.votes.length>10000)
      ||i===8&&(!Array.isArray(p.history)||p.history.length>30000)
      ||i===14&&(!Array.isArray(p.open)||p.open.length>10000)
      ||i===9&&(!Array.isArray(p.open)||!Array.isArray(p.audit_events)||p.open.length>10000||p.audit_events.length>20000)))
    return fail('INVALID_SYNTHETIC_LINKED_PLAN');
  // Bind the digest and every subsequent import to the same private snapshot.
  // Callers may otherwise mutate the plan while an asynchronous import runs.
  try { plans=structuredClone(plans); } catch { return fail('INVALID_SYNTHETIC_LINKED_PLAN'); }
  const digest=planDigest(plans);
  const read=async()=>rows(await sql`SELECT step_number,manifest_digest FROM fam_linked_rehearsal_checkpoints
    WHERE run_id=${runId};`);
  const checkpoint=async step=>sql.begin(async tx=>{
    const existing=rows(await tx`SELECT step_number,manifest_digest FROM fam_linked_rehearsal_checkpoints
      WHERE run_id=${runId} AND step_number=Unwrap(CAST(${step} AS Uint32));`);
    if(existing.length)return existing.length===1&&existing[0].manifest_digest===digest;
    await tx`INSERT INTO fam_linked_rehearsal_checkpoints(run_id,step_number,manifest_digest,completed_at)
      VALUES(${runId},Unwrap(CAST(${step} AS Uint32)),${digest},CurrentUtcTimestamp());`;
    return true;
  });
  const importStep = (index, importer, input) => index===6 ? importLinkedIdeaBatches(importer,input)
    : index===0 ? importLinkedListingBatches(importer,input)
    : supportsLinkedRowBatches(steps[index].name)
    ? importLinkedRowBatches(steps[index].name, importer, input) : importer.importBatch(input);
  let currentStep='checkpoint';
  try{
    if(!await checkpoint(0))return fail('LINKED_MANIFEST_MISMATCH');
    const receipts=await read();
    const numbers=receipts.map(r=>Number(r.step_number)).sort((a,b)=>a-b);
    if(receipts.some(r=>r.manifest_digest!==digest)||numbers.length>plans.length+1
      ||numbers.some((n,i)=>n!==i))return fail('LINKED_CHECKPOINT_MISMATCH');
    const completed=numbers.length-1;
    // Catalogue and its bootstrap seals must be checked before linked rows.
    // Existing shorter synthetic plans retain their original checkpoint order.
    const order=plans.length>=18?[17,...(plans.length>=20?[19]:[]),...Array.from({length:17},(_,i)=>i),
      ...(plans.length>=19?[18]:[]),...(plans.length>=21?[20]:[]),...(plans.length>=22?[21]:[]),
      ...(plans.length>=23?[22]:[]),...(plans.length>=24?[23]:[]),...(plans.length>=25?[24]:[])]
      :Array.from({length:plans.length},(_,i)=>i);
    for(let ordinal=0;ordinal<order.length;ordinal++){
      const i=order[ordinal];
      currentStep=steps[i].name;
      const importer=steps[i].factory(sql,plans[i],plans,{mediaStore,runId});
      const input=i===6?plans[i].content:plans[i];
      if(ordinal<completed){
        if(!await targetExists(sql,i,plans[i],runId))return fail('LINKED_COMMITTED_TARGET_MISSING');
        const verifier=steps[i].factory(readOnlyReplayClient(sql),plans[i],plans,{runId,mediaStore:mediaStore
          ? {get:key=>mediaStore.get(key),async delete(){throw Error('read-only media verification');}} : undefined});
        const replay=await importStep(i,verifier,plans[i]);
        if(isValidatedEmpty(i,replay,plans[i]))continue;
        if(!replay.ok||replay.inserted!==0||replay.unchanged!==(i===14?plans[i].rows.length+plans[i].open.length:i===9?plans[i].rows.length+plans[i].open.length+plans[i].audit_events.length:i===8?plans[i].requests.length+plans[i].history.length:i===6?plans[i].content.ideas.length:i===5?plans[i].announcements.length+plans[i].polls.length+plans[i].votes.length:plans[i][steps[i].rows].length))
          return fail('LINKED_COMMITTED_TARGET_MISMATCH');
        continue;
      }
      await beforeImport(steps[i].name);
      const result=await importStep(i,importer,plans[i]);
      if(!result.ok&&!isValidatedEmpty(i,result,plans[i]))return {...fail('LINKED_IMPORT_FAILED'),step:steps[i].name,reason:result.code??'UNKNOWN'};
      if(i===17&&!await targetExists(sql,i,plans[i],runId))return fail('LINKED_COMMITTED_TARGET_MISMATCH');
      await afterImport(steps[i].name);
      if(!await checkpoint(ordinal+1))return fail('LINKED_CHECKPOINT_MISMATCH');
    }
    return {ok:true,code:'SYNTHETIC_LINKED_REHEARSAL_COMPLETE',steps:plans.length,manifest_digest:digest,
      live_cutover_authorized:false};
  }catch{return {...fail('LINKED_REHEARSAL_INTERRUPTED_OR_FAILED'),step:currentStep};}
}

// Export the scoped records only after every checkpoint and target value has
// been verified. Media object bytes are stored separately and require their
// own verified backup. The read-only client forbids repairs during export.
export const MAX_SYNTHETIC_RECORD_PARTS_BYTES=256*1024*1024;
export async function backupSyntheticLinkedMigration({sql,runId,plans,mediaStore,maxBytes=8*1024*1024}={}){
  const failed=code=>({ok:false,code,live_cutover_authorized:false});
  if(typeof sql!=='function'||typeof sql.begin!=='function'
    ||![8*1024*1024,MAX_SYNTHETIC_RECORD_PARTS_BYTES].includes(maxBytes))return failed('INVALID_LINKED_BACKUP_INPUT');
  try{
    // Encode exactly the snapshot verified below, even if the caller changes it.
    plans=structuredClone(plans);
    const verified=await rehearseSyntheticLinkedMigration({sql:readOnlyReplayClient(sql),runId,plans,mediaStore});
    if(!verified.ok||verified.steps!==plans.length)return failed('LINKED_BACKUP_TARGET_UNVERIFIED');
    const encoded=encodeLinkedBackup(plans,verified.manifest_digest,maxBytes);
    if(!encoded)return failed('LINKED_BACKUP_TOO_LARGE');
    return {ok:true,...encoded,live_cutover_authorized:false};
  }catch{return failed('LINKED_BACKUP_TARGET_UNVERIFIED');}
}

// The caller must keep the digest separately in trusted storage. This format
// provides integrity, not encryption or permission to restore a live system.
export function decodeSyntheticLinkedBackup(bytes,expectedSha256,{maxBytes=8*1024*1024}={}){
  const failed=code=>({ok:false,code,live_cutover_authorized:false});
  if(![8*1024*1024,MAX_SYNTHETIC_RECORD_PARTS_BYTES].includes(maxBytes)
      ||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>maxBytes
      ||typeof expectedSha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedSha256))return failed('INVALID_LINKED_BACKUP_INPUT');
  const actual=createHash('sha256').update(bytes).digest();
  if(!timingSafeEqual(actual,Buffer.from(expectedSha256,'hex')))return failed('LINKED_BACKUP_DIGEST_MISMATCH');
  try{
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!value||Object.keys(value).length!==3||value.version!==1||!Array.isArray(value.plans)
        ||![16,17,18,19,20,21,22,23,24,steps.length].includes(value.plans.length)||value.manifest_digest!==planDigest(value.plans))return failed('INVALID_LINKED_BACKUP_FORMAT');
    return {ok:true,plans:value.plans,manifest_digest:value.manifest_digest,live_cutover_authorized:false};
  }catch{return failed('INVALID_LINKED_BACKUP_FORMAT');}
}

// Restore into a disposable synthetic target using the same guarded importers.
// A new run ID keeps the original checkpoint evidence intact. Dependencies
// such as school and linked accounts must already have been reconciled.
export async function restoreSyntheticLinkedBackup({sql,runId,bytes,sha256,maxBytes,mediaStore,afterImport}={}){
  const decoded=decodeSyntheticLinkedBackup(bytes,sha256,{maxBytes});
  if(!decoded.ok)return decoded;
  return rehearseSyntheticLinkedMigration({sql,runId,plans:decoded.plans,mediaStore,afterImport});
}
