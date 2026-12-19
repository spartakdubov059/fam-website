import {toLegacyEventListingImportPlan} from './legacy-event-migration.mjs';
import {createListingYdbImporter} from './listing-ydb-import.mjs';
import {createHash} from 'node:crypto';

const fail=code=>({ok:false,code,live_import_authorized:false});
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

export function prepareLinkedLegacyEvents(plan,existingListings){
  if(plan?.code!=='LEGACY_EVENTS_LINKED_PLAN'||!hex.test(plan.source_digest)
    ||!hex.test(plan.snapshot_digest)||!Array.isArray(plan.rows)||!Array.isArray(existingListings))
    return fail('INVALID_LINKED_LEGACY_EVENTS');
  const listings=toLegacyEventListingImportPlan(plan.review_plan);
  if(!listings.ok||JSON.stringify(listings.listings)!==JSON.stringify(plan.rows))
    return fail('LINKED_LEGACY_EVENT_PLAN_MISMATCH');
  const ids=new Set(existingListings.map(row=>row.id));
  for(const event of plan.review_plan.events){
    if(ids.has(event.id)||event.review_snapshot.reviewed_by===event.user_id
      ||event.source_snapshot.organizer_id!==event.user_id)
      return fail('LINKED_LEGACY_EVENT_CONFLICT');
    ids.add(event.id);
  }
  return {ok:true,listings};
}

// Reviewed historical events enter the normal listing store as hidden items.
// The reviewer and organizer must have current, verified target identities.
export function createLinkedLegacyEventImporter(sql,existingListings,mediaStore){
  const importer=createListingYdbImporter(sql);
  return {async importBatch(plan){
    const prepared=prepareLinkedLegacyEvents(plan,existingListings);
    if(!prepared.ok)return prepared;
    try{
      for(const event of plan.review_plan.events){
        const reviewer=event.review_snapshot.reviewed_by;
        if(!uuid.test(reviewer))return fail('LINKED_LEGACY_EVENT_REVIEWER_INVALID');
        const [reviewers]=await sql`SELECT school_id,role,active FROM fam_user_profiles WHERE user_id=${reviewer} LIMIT 2;`;
        if(reviewers.length!==1||reviewers[0].school_id!==event.school_id||reviewers[0].active!==true
          ||!['school_admin','council_member'].includes(reviewers[0].role))return fail('LINKED_LEGACY_EVENT_REVIEWER_UNAUTHORIZED');
        const [owners]=await sql`SELECT school_id,active,issuer,subject FROM fam_user_profiles WHERE user_id=${event.user_id} LIMIT 2;`;
        if(owners.length!==1||owners[0].school_id!==event.school_id||owners[0].active!==true)
          return fail('LINKED_LEGACY_EVENT_OWNER_UNLINKED');
        const [links]=await sql`SELECT issuer,subject FROM fam_legacy_migration_links
          WHERE user_id=${event.source_snapshot.organizer_id} LIMIT 2;`;
        if(links.length!==1||typeof links[0].issuer!=='string'||!links[0].issuer
          ||typeof links[0].subject!=='string'||!links[0].subject
          ||links[0].issuer!==owners[0].issuer||links[0].subject!==owners[0].subject)
          return fail('LINKED_LEGACY_EVENT_OWNER_PROOF_MISSING');
        const [suspensions]=await sql`SELECT suspension_id FROM fam_account_suspensions WHERE target_id=${reviewer}
          AND school_id=${event.school_id} AND status='active' AND expires_at > CurrentUtcTimestamp() LIMIT 1;`;
        if(suspensions.length)return fail('LINKED_LEGACY_EVENT_REVIEWER_SUSPENDED');
      }
      for(const item of prepared.listings.listing_media??[]){
        const bytes=await mediaStore?.get?.(item.image_key);
        if(!Buffer.isBuffer(bytes)||bytes.length!==item.byte_length||hash(bytes)!==item.target_sha256)
          return fail('LINKED_LEGACY_EVENT_MEDIA_MISMATCH');
      }
      if(!prepared.listings.listings.length)return {ok:true,inserted:0,unchanged:0};
      return importer.importBatch(prepared.listings);
    }catch{return fail('LINKED_LEGACY_EVENT_IMPORT_FAILED');}
  }};
}
