import {createHash} from 'node:crypto';
import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const ACTIVE_STATES=new Set(['queued','retry','processing','manual_review']);
const QUEUE_STATES=new Set([...ACTIVE_STATES,'approved','rejected','failed','superseded']);
const REASONS=new Set(['stale_not_current','terminal_queue_state','privacy_exclusion']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const errCode=error=>{const seen=new Set();let current=error;for(let i=0;i<8&&current&&!seen.has(current);i++,current=current.cause){
  seen.add(current);if(typeof current.importCode==='string')return current.importCode;}return null;};
const validTime=value=>{try{toYdbTimestamp(value);return Number.isFinite(Date.parse(value));}catch{return false;}};

export function prepareAvatarReviewImportPlan(mapped){
  if(!exact(mapped,['ok','code','reviews','pending_media','integrity','source_receipts','review_manifest','excluded','live_import_authorized'])
      ||mapped.ok!==true||mapped.code!=='AVATAR_REVIEW_MAPPING_READY'||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.reviews)||mapped.reviews.length>10000
      ||!Array.isArray(mapped.pending_media)||!Array.isArray(mapped.integrity)||!Array.isArray(mapped.source_receipts)
      ||!Array.isArray(mapped.review_manifest)||!Array.isArray(mapped.excluded)||mapped.source_receipts.length>10000)return fail('INVALID_AVATAR_REVIEW_IMPORT_PLAN');
  if(!mapped.reviews.length&&(!mapped.source_receipts.length||mapped.source_receipts.length>10000
      ||mapped.source_receipts.some(row=>row?.decision!=='exclude')))
    return fail('INVALID_AVATAR_REVIEW_IMPORT_PLAN');
  const receiptById=new Map(),decisionById=new Map(),excludedById=new Map(),reviewById=new Map(),mediaByKey=new Map(),integrityById=new Map();
  for(const receipt of mapped.source_receipts){
    if(!exact(receipt,['source_id','user_id','school_id','source_status','created_at','source_sha256','current_request_match','decision'])
        ||!UUID.test(receipt.source_id)||!UUID.test(receipt.user_id)||typeof receipt.school_id!=='string'||!receipt.school_id.trim()
        ||!QUEUE_STATES.has(receipt.source_status)||!validTime(receipt.created_at)||!HASH.test(receipt.source_sha256)
        ||typeof receipt.current_request_match!=='boolean'||!['retain','exclude'].includes(receipt.decision)||receiptById.has(receipt.source_id))
      return fail('INVALID_AVATAR_REVIEW_SOURCE_RECEIPT');
    receiptById.set(receipt.source_id,receipt);
  }
  for(const decision of mapped.review_manifest){
    if(!exact(decision,['queue_id','source_sha256','decision','reason_code','reviewed_by','reviewed_at'])
        ||!UUID.test(decision.queue_id)||!HASH.test(decision.source_sha256)||!['retain','exclude'].includes(decision.decision)
        ||!UUID.test(decision.reviewed_by)||!validTime(decision.reviewed_at)
        ||(decision.decision==='retain'&&decision.reason_code!==null)
        ||(decision.decision==='exclude'&&!REASONS.has(decision.reason_code))||decisionById.has(decision.queue_id))
      return fail('INVALID_AVATAR_REVIEW_DECISION');
    decisionById.set(decision.queue_id,decision);
  }
  if(receiptById.size!==decisionById.size||receiptById.size!==mapped.source_receipts.length)return fail('AVATAR_REVIEW_DECISION_COUNT_MISMATCH');
  for(const [id,receipt] of receiptById){
    const decision=decisionById.get(id);
    if(!decision||decision.source_sha256!==receipt.source_sha256||decision.decision!==receipt.decision
        ||Date.parse(decision.reviewed_at)<Date.parse(receipt.created_at)
        ||(decision.decision==='retain'&&(!receipt.current_request_match||!ACTIVE_STATES.has(receipt.source_status)))
        ||(decision.decision==='exclude'&&decision.reason_code==='stale_not_current'&&receipt.current_request_match)
        ||(decision.decision==='exclude'&&decision.reason_code==='terminal_queue_state'&&ACTIVE_STATES.has(receipt.source_status)))
      return fail('AVATAR_REVIEW_DECISION_MISMATCH');
    if(decision.decision==='exclude')excludedById.set(id,{source_id:id,reason_code:decision.reason_code});
  }
  if(mapped.excluded.length!==excludedById.size||mapped.excluded.some(row=>{
    if(!exact(row,['source_id','reason_code']))return true;
    const expected=excludedById.get(row.source_id);return !expected||expected.reason_code!==row.reason_code;
  }))return fail('AVATAR_REVIEW_EXCLUSIONS_MISMATCH');
  for(const row of mapped.reviews){
    if(!exact(row,['id','user_id','school_id','image_key','status','created_at','reviewed_by','reviewed_at'])
        ||!UUID.test(row.id)||!UUID.test(row.user_id)||typeof row.school_id!=='string'||!row.school_id.trim()
        ||typeof row.image_key!=='string'||!new RegExp(`^pending/${row.user_id}/${UUID.source.slice(1,-1)}\\.webp$`,'i').test(row.image_key)
        ||row.status!=='pending'||row.reviewed_by!==''||row.reviewed_at!==null||!validTime(row.created_at)
        ||reviewById.has(row.id)||excludedById.has(row.id))return fail('INVALID_AVATAR_REVIEW_TARGET_ROW');
    const receipt=receiptById.get(row.id),decision=decisionById.get(row.id);
    if(!receipt||!decision||decision.decision!=='retain'||receipt.user_id!==row.user_id
        ||receipt.school_id!==row.school_id||receipt.created_at!==row.created_at)return fail('AVATAR_REVIEW_TARGET_RELATION_MISMATCH');
    reviewById.set(row.id,row);
  }
  for(const row of mapped.pending_media){
    if(!exact(row,['object_key','user_id','created_at','status','claim_token','claim_until'])
        ||!UUID.test(row.user_id)||typeof row.object_key!=='string'
        ||!new RegExp(`^pending/${row.user_id}/${UUID.source.slice(1,-1)}\\.webp$`,'i').test(row.object_key)
        ||!validTime(row.created_at)||row.status!=='linked'||row.claim_token!==''||row.claim_until!==row.created_at
        ||mediaByKey.has(row.object_key))return fail('INVALID_AVATAR_REVIEW_MEDIA_ROW');
    mediaByKey.set(row.object_key,row);
  }
  for(const row of mapped.integrity){
    if(!exact(row,['review_id','user_id','image_key','source_key_sha256','source_sha256','target_sha256','byte_length','created'])
        ||!UUID.test(row.review_id)||!UUID.test(row.user_id)||typeof row.image_key!=='string'||!HASH.test(row.source_key_sha256)
        ||!HASH.test(row.source_sha256)||!HASH.test(row.target_sha256)||!Number.isSafeInteger(row.byte_length)
        ||row.byte_length<1||row.byte_length>2*1024*1024||typeof row.created!=='boolean'||integrityById.has(row.review_id))
      return fail('INVALID_AVATAR_REVIEW_INTEGRITY');
    integrityById.set(row.review_id,row);
  }
  if(reviewById.size!==mapped.reviews.length||reviewById.size!==mapped.pending_media.length||reviewById.size!==mapped.integrity.length)
    return fail('AVATAR_REVIEW_PLAN_ROW_COUNT_MISMATCH');
  for(const [id,review] of reviewById){
    const media=mediaByKey.get(review.image_key),integrity=integrityById.get(id);
    if(!media||!integrity||media.user_id!==review.user_id||media.created_at!==review.created_at
        ||integrity.user_id!==review.user_id||integrity.image_key!==review.image_key)return fail('AVATAR_REVIEW_MEDIA_RELATION_MISMATCH');
  }
  if(receiptById.size!==mapped.review_manifest.length)return fail('AVATAR_REVIEW_SOURCE_COUNT_MISMATCH');
  return {ok:true,reviews:[...reviewById.values()].sort((a,b)=>a.id.localeCompare(b.id)),
    mediaByKey,integrityById,receiptById,decisions:[...decisionById.values()].sort((a,b)=>a.queue_id.localeCompare(b.queue_id)),excluded:excludedById};
}

function exactStoredAvatar(row,expected){
  return row.id===expected.id&&row.user_id===expected.user_id&&row.school_id===expected.school_id
    &&row.image_key===expected.image_key&&row.status==='pending'&&row.exact_created===true
    &&row.reviewed_by===''&&row.reviewed_at==null;
}

// Recreates only current pending requests after private-byte reconciliation and
// verified account linking. It leaves them pending for a fresh human decision.
export function createAvatarReviewYdbImporter(sql,{mediaStore,onError=()=>{}}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof mediaStore?.delete!=='function'||typeof onError!=='function')
    throw new TypeError('transactional YDB and private media cleanup are required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid avatar review query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  async function importChunk(mapped,{preserveStagedMedia=false}={}){
    const plan=prepareAvatarReviewImportPlan(mapped);if(!plan.ok)return plan;
    const cleanup=async()=>{
      const failures=[];
      for(const item of [...plan.integrityById.values()].reverse())if(item.created){
        try{
          const [media,reviews,listings,ideas]=await Promise.all([
            sql`SELECT object_key FROM fam_pending_media WHERE object_key = ${item.image_key} LIMIT 1;`,
            sql`SELECT id FROM fam_avatar_reviews WHERE image_key = ${item.image_key} LIMIT 1;`,
            sql`SELECT id FROM fam_listings WHERE image_key = ${item.image_key} LIMIT 1;`,
            sql`SELECT idea_id FROM fam_idea_images WHERE object_key = ${item.image_key} LIMIT 1;`,
          ]);
          if([media,reviews,listings,ideas].some(result=>rows(result).length>0))continue;
          await mediaStore.delete(item.image_key);
        }catch{failures.push(item.image_key);}
      }
      return failures;
    };
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      const authorizedReviewers=new Set();
      for(const decision of plan.decisions){
        const receipt=plan.receiptById.get(decision.queue_id);
        if(decision.reviewed_by===receipt.user_id)abort('AVATAR_REVIEW_REVIEWER_NOT_AUTHORIZED');
        const scope=JSON.stringify([decision.reviewed_by,receipt.school_id]);
        if(authorizedReviewers.has(scope))continue;
        const reviewer=rows(await tx`SELECT school_id,role,active FROM fam_user_profiles WHERE user_id = ${decision.reviewed_by} LIMIT 2;`);
        if(reviewer.length!==1||reviewer[0].school_id!==receipt.school_id||reviewer[0].active!==true
            ||!['school_admin','council_member'].includes(reviewer[0].role))
          abort('AVATAR_REVIEW_REVIEWER_NOT_AUTHORIZED');
        const suspension=rows(await tx`SELECT suspension_id FROM fam_account_suspensions WHERE target_id = ${decision.reviewed_by}
          AND school_id = ${receipt.school_id} AND status = 'active' AND expires_at > CurrentUtcTimestamp() LIMIT 1;`);
        if(suspension.length)abort('AVATAR_REVIEW_REVIEWER_SUSPENDED');
        authorizedReviewers.add(scope);
      }
      for(const review of plan.reviews){
        const owner=rows(await tx`SELECT school_id,active FROM fam_user_profiles WHERE user_id = ${review.user_id} LIMIT 2;`);
        if(owner.length!==1||owner[0].school_id!==review.school_id||owner[0].active!==true)
          abort('AVATAR_REVIEW_TARGET_OWNER_UNLINKED_OR_INACTIVE');
        const active=rows(await tx`SELECT id FROM fam_avatar_reviews WHERE user_id = ${review.user_id} AND status = 'pending' LIMIT 2;`);
        if(active.length>1||(active.length===1&&active[0].id!==review.id))abort('AVATAR_REVIEW_PENDING_REQUEST_CONFLICT');
        const createdAt=toYdbTimestamp(review.created_at);
        const existing=rows(await tx`SELECT id,user_id,school_id,image_key,status,
          created_at = CAST(${createdAt} AS Timestamp) AS exact_created,reviewed_by,reviewed_at
          FROM fam_avatar_reviews WHERE id = ${review.id} LIMIT 2;`);
        if(existing.length>1||(existing.length===1&&!exactStoredAvatar(existing[0],review)))abort('AVATAR_REVIEW_TARGET_CONFLICT');
        const media=plan.mediaByKey.get(review.image_key);
        const mediaCreated=toYdbTimestamp(media.created_at);
        const existingMedia=rows(await tx`SELECT user_id,
          created_at = CAST(${mediaCreated} AS Timestamp) AS exact_created,status,claim_token,claim_until FROM fam_pending_media
          WHERE object_key = ${review.image_key} LIMIT 2;`);
        if(existingMedia.length>1)abort('AVATAR_REVIEW_MEDIA_TARGET_CONFLICT');
        if(existingMedia.length===1){
          const item=existingMedia[0];
          if(item.user_id!==review.user_id||item.exact_created!==true
              ||!['pending','linked'].includes(item.status))abort('AVATAR_REVIEW_MEDIA_TARGET_CONFLICT');
          const listingRefs=rows(await tx`SELECT id FROM fam_listings WHERE image_key = ${review.image_key} LIMIT 1;`);
          const ideaRefs=rows(await tx`SELECT idea_id FROM fam_idea_images WHERE object_key = ${review.image_key} LIMIT 1;`);
          const avatarRefs=rows(await tx`SELECT id FROM fam_avatar_reviews WHERE image_key = ${review.image_key} AND id != ${review.id} LIMIT 1;`);
          if(listingRefs.length||ideaRefs.length||avatarRefs.length)abort('AVATAR_REVIEW_MEDIA_TARGET_CONFLICT');
          if(item.status==='pending')await tx`UPDATE fam_pending_media SET status = 'linked', claim_token = '',
            claim_until = Unwrap(CAST(${toYdbTimestamp(media.claim_until)} AS Timestamp)) WHERE object_key = ${review.image_key}
            AND user_id = ${review.user_id} AND status = 'pending';`;
        }else{
          const listingRefs=rows(await tx`SELECT id FROM fam_listings WHERE image_key = ${review.image_key} LIMIT 1;`);
          const ideaRefs=rows(await tx`SELECT idea_id FROM fam_idea_images WHERE object_key = ${review.image_key} LIMIT 1;`);
          const avatarRefs=rows(await tx`SELECT id FROM fam_avatar_reviews WHERE image_key = ${review.image_key} LIMIT 1;`);
          if(listingRefs.length||ideaRefs.length||avatarRefs.length)abort('AVATAR_REVIEW_MEDIA_TARGET_CONFLICT');
          const created=toYdbTimestamp(media.created_at),claimUntil=toYdbTimestamp(media.claim_until);
          await tx`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
            VALUES (${media.object_key},${media.user_id},Unwrap(CAST(${created} AS Timestamp)),'linked','',Unwrap(CAST(${claimUntil} AS Timestamp)));`;
        }
        if(existing.length===0){
          const created=createdAt;
          await tx`INSERT INTO fam_avatar_reviews (id,user_id,school_id,image_key,status,created_at,reviewed_by,reviewed_at)
            VALUES (${review.id},${review.user_id},${review.school_id},${review.image_key},'pending',
              Unwrap(CAST(${created} AS Timestamp)),'',CAST(NULL AS Timestamp?));`;
          const confirmed=rows(await tx`SELECT id,user_id,school_id,image_key,status,
            created_at = CAST(${created} AS Timestamp) AS exact_created,reviewed_by,reviewed_at
            FROM fam_avatar_reviews WHERE id = ${review.id} LIMIT 2;`);
          if(confirmed.length!==1||!exactStoredAvatar(confirmed[0],review))throw Error('avatar review import postcondition failed');
          inserted++;
        }else unchanged++;
      }
      return {ok:true,code:'AVATAR_REVIEW_BATCH_IMPORTED',inserted,unchanged,excluded:plan.excluded.size,
        review_manifest_sha256:createHash('sha256').update(JSON.stringify(plan.decisions)).digest('hex'),live_import_authorized:false};
    });}catch(error){
      // A multi-transaction import must retain staged bytes for a safe retry.
      if(preserveStagedMedia){try{onError(error);}catch{}
        return fail(errCode(error)??'AVATAR_REVIEW_IMPORT_ROLLED_BACK');}
      let leftovers=[];try{leftovers=await cleanup();}catch{leftovers=['cleanup-failed'];}
      if(leftovers.length)return fail('AVATAR_MEDIA_CLEANUP_REQUIRED');
      try{onError(error);}catch{}
      return fail(errCode(error)??'AVATAR_REVIEW_IMPORT_ROLLED_BACK');
    }
  }
  return Object.freeze({async importBatch(mapped){
    const plan=prepareAvatarReviewImportPlan(mapped);if(!plan.ok)return plan;
    if(mapped.source_receipts.length<=500)return importChunk(mapped);
    // Validate the entire manifest before committing any bounded transaction.
    let inserted=0,unchanged=0,excluded=0,completed=0;
    for(let offset=0;offset<plan.decisions.length;offset+=500){
      const decisions=plan.decisions.slice(offset,offset+500);
      const ids=new Set(decisions.map(row=>row.queue_id));
      const reviews=plan.reviews.filter(row=>ids.has(row.id));
      const keys=new Set(reviews.map(row=>row.image_key));
      const chunk={...mapped,reviews,pending_media:mapped.pending_media.filter(row=>keys.has(row.object_key)),
        integrity:mapped.integrity.filter(row=>ids.has(row.review_id)),
        source_receipts:mapped.source_receipts.filter(row=>ids.has(row.source_id)),review_manifest:decisions,
        excluded:mapped.excluded.filter(row=>ids.has(row.source_id))};
      const result=await importChunk(chunk,{preserveStagedMedia:true});
      if(!result.ok)return {...result,completed_source_rows:completed,staged_media_preserved:true,inserted,unchanged,excluded};
      inserted+=result.inserted;unchanged+=result.unchanged;excluded+=result.excluded;completed+=decisions.length;
    }
    return {ok:true,code:'AVATAR_REVIEW_BATCH_IMPORTED',inserted,unchanged,excluded,
      review_manifest_sha256:createHash('sha256').update(JSON.stringify(plan.decisions)).digest('hex'),live_import_authorized:false};
  }});
}
