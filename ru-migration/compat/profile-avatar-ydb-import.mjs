import {createHash} from 'node:crypto';
import {canTransferLegacyAvatar} from './legacy-avatar-eligibility.mjs';
import {mapLegacyProfileSnapshot,legacyProfileStageDigest} from '../app/backend/services/legacy-profile-migration.mjs';
import {toYdbTimestamp} from './notification-read-ydb-import.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const PROFILE_FIELDS=['id','school_id','role','first_name','last_name','class_name','city','avatar_url','person_type',
  'staff_position','staff_verification_status'];
const ROLES=new Set(['student','council_member','school_admin']);
const PERSON_TYPES=new Set(['student','school_staff','parent']);
const STAFF_STATES=new Set(['not_required','pending','approved','rejected']);
const MAX_PROFILE_AVATAR_ROWS=10000,MAX_PROFILE_AVATAR_BYTES=64*1024*1024,PROFILE_AVATAR_IMPORT_CHUNK_SIZE=500;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const sha256=value=>createHash('sha256').update(value).digest('hex');
const validTime=value=>{try{toYdbTimestamp(value);return Number.isFinite(Date.parse(value));}catch{return false;}};
const errorCode=error=>{for(let value=error,i=0;value&&i<8;value=value.cause,i++)if(typeof value.importCode==='string')return value.importCode;return null;};

export function prepareProfileAvatarYdbImportPlan(exported){
  if(exported?.ok!==true||exported.code!=='LEGACY_PROFILES_EXPORTED'||exported.live_import_authorized!==false
      ||!Array.isArray(exported.stage_snapshots)||exported.stage_snapshots.length>MAX_PROFILE_AVATAR_ROWS
      ||exported.row_count!==exported.stage_snapshots.length||!HASH.test(exported.source_digest||'')
      ||!Number.isSafeInteger(exported.avatar_count)||exported.avatar_count<0
      ||!Number.isSafeInteger(exported.source_avatar_count)||exported.source_avatar_count<0
      ||!Number.isSafeInteger(exported.avatar_deferred_count)||exported.avatar_deferred_count<0
      ||exported.avatar_count+exported.avatar_deferred_count!==exported.source_avatar_count
      ||exported.source_avatar_count>exported.stage_snapshots.length
      ||!HASH.test(exported.stage_manifest_sha256||'')
      ||sha256(JSON.stringify(exported.stage_snapshots))!==exported.stage_manifest_sha256
      ||!Array.isArray(exported.pending_avatar_media)||exported.pending_avatar_media.length>MAX_PROFILE_AVATAR_ROWS)
    return fail('INVALID_PROFILE_AVATAR_IMPORT_PLAN');
  const profiles=new Map();
  for(const entry of exported.stage_snapshots){
    if(!exact(entry,['profile','authStatus','authorityReviewRequired'])||!entry.profile||typeof entry.profile!=='object'
        ||!exact(entry.profile,PROFILE_FIELDS)||!exact(entry.authStatus,['deletedAt','bannedUntil','isAnonymous','checkedAt'])
        ||typeof entry.profile.id!=='string'||!UUID.test(entry.profile.id)||typeof entry.profile.school_id!=='string'
        ||!entry.profile.school_id.trim()||!(entry.profile.avatar_url===null||typeof entry.profile.avatar_url==='string')
        ||entry.profile.avatar_url!==null&&entry.profile.avatar_url!==''
        ||!ROLES.has(entry.profile.role)||!PERSON_TYPES.has(entry.profile.person_type)
        ||!STAFF_STATES.has(entry.profile.staff_verification_status)
        ||typeof entry.profile.first_name!=='string'&&entry.profile.first_name!==null
        ||typeof entry.profile.last_name!=='string'&&entry.profile.last_name!==null
        ||typeof entry.profile.class_name!=='string'&&entry.profile.class_name!==null
        ||typeof entry.profile.city!=='string'&&entry.profile.city!==null
        ||typeof entry.profile.staff_position!=='string'&&entry.profile.staff_position!==null
        ||typeof entry.authStatus.isAnonymous!=='boolean'
        ||entry.authStatus.deletedAt!==null&&!validTime(entry.authStatus.deletedAt)
        ||entry.authStatus.bannedUntil!==null&&!validTime(entry.authStatus.bannedUntil)
        ||!Number.isSafeInteger(entry.authStatus.checkedAt)||entry.authStatus.checkedAt<0
        ||entry.authorityReviewRequired!==(entry.profile.role!=='student'||entry.profile.person_type!=='student'
          ||entry.profile.staff_verification_status!=='not_required'
          ||(entry.profile.staff_position!==null&&entry.profile.staff_position!==''))
        ||profiles.has(entry.profile.id))return fail('INVALID_PROFILE_AVATAR_STAGE');
    profiles.set(entry.profile.id,entry);
  }
  if(exported.avatar_deferred_count===0&&exported.deferred_avatar_receipts!==undefined
    &&(!Array.isArray(exported.deferred_avatar_receipts)||exported.deferred_avatar_receipts.length!==0
      ||!HASH.test(exported.deferred_avatar_manifest_sha256||'')
      ||sha256(JSON.stringify(exported.deferred_avatar_receipts))!==exported.deferred_avatar_manifest_sha256))
    return fail('INVALID_DEFERRED_AVATAR_RECEIPT');
  if(exported.avatar_deferred_count>0){
    const receipts=exported.deferred_avatar_receipts;
    if(!Array.isArray(receipts)||receipts.length!==exported.avatar_deferred_count
      ||!HASH.test(exported.deferred_avatar_manifest_sha256||'')
      ||sha256(JSON.stringify(receipts))!==exported.deferred_avatar_manifest_sha256)
      return fail('DEFERRED_AVATAR_REVIEW_REQUIRED');
    const seen=new Set();
    for(const receipt of receipts){
      if(!exact(receipt,['user_id','source_sha256','disposition','reviewed_by','reason_code','archive_receipt'])
        ||!UUID.test(receipt.user_id)||!UUID.test(receipt.reviewed_by)||!HASH.test(receipt.source_sha256)
        ||seen.has(receipt.user_id)||!profiles.has(receipt.user_id)
        ||!['restricted_archive','exclude'].includes(receipt.disposition)
        ||(receipt.disposition==='restricted_archive'?(receipt.reason_code!=='preserve_for_review'||!HASH.test(receipt.archive_receipt))
          :(!['account_deleted','legal_exclusion'].includes(receipt.reason_code)||receipt.archive_receipt!==null)))
        return fail('INVALID_DEFERRED_AVATAR_RECEIPT');
      const entry=profiles.get(receipt.user_id),auth=entry.authStatus;
      const eligible=canTransferLegacyAvatar(entry.profile,auth);
      if(eligible)return fail('INVALID_DEFERRED_AVATAR_RECEIPT');
      seen.add(receipt.user_id);
    }
  }
  const seenIds=new Set(),seenKeys=new Set(),rows=[];let totalSourceBytes=0,totalTargetBytes=0;
  for(const item of exported.pending_avatar_media){
    const fields=['review_id','user_id','school_id','image_key','source_key_sha256','source_sha256','target_sha256',
      'byte_length','target_byte_length','created','created_at'];
    if(!exact(item,fields)||!UUID.test(item.review_id)||!UUID.test(item.user_id)||typeof item.school_id!=='string'
        ||!item.school_id.trim()||typeof item.image_key!=='string'
        ||!new RegExp(`^pending/${item.user_id}/${UUID.source.slice(1,-1)}\\.webp$`,'i').test(item.image_key)
        ||!HASH.test(item.source_key_sha256)||!HASH.test(item.source_sha256)||!HASH.test(item.target_sha256)
        ||!Number.isSafeInteger(item.byte_length)||item.byte_length<1||item.byte_length>2*1024*1024
        ||!Number.isSafeInteger(item.target_byte_length)||item.target_byte_length<1||item.target_byte_length>2*1024*1024
        ||typeof item.created!=='boolean'||!validTime(item.created_at)||seenIds.has(item.review_id)||seenKeys.has(item.image_key))
      return fail('INVALID_PROFILE_AVATAR_RECEIPT');
    const profile=profiles.get(item.user_id);
    const auth=profile?.authStatus;
    const eligible=profile&&canTransferLegacyAvatar(profile.profile,auth);
    if(!profile||profile.profile.school_id!==item.school_id||profile.profile.avatar_url!==''||!eligible
      ||exported.deferred_avatar_receipts?.some(receipt=>receipt.user_id===item.user_id))
      return fail('PROFILE_AVATAR_LINK_OR_AUTHORITY_REQUIRED');
    seenIds.add(item.review_id);seenKeys.add(item.image_key);rows.push(Object.freeze({...item}));
    totalSourceBytes+=item.byte_length;totalTargetBytes+=item.target_byte_length;
    if(totalSourceBytes>MAX_PROFILE_AVATAR_BYTES||totalTargetBytes>MAX_PROFILE_AVATAR_BYTES)
      return fail('PROFILE_AVATAR_IMPORT_BYTE_LIMIT_EXCEEDED');
  }
  if(exported.avatar_count!==rows.length)return fail('PROFILE_AVATAR_RECEIPT_COUNT_MISMATCH');
  for(const entry of profiles.values())if(entry.profile.avatar_url!==null&&entry.profile.avatar_url!==''
      &&!rows.some(row=>row.user_id===entry.profile.id))return fail('PROFILE_AVATAR_RECEIPT_MISSING');
  rows.sort((a,b)=>a.review_id.localeCompare(b.review_id));
  if(!HASH.test(exported.avatar_media_manifest_sha256||'')
      ||sha256(JSON.stringify(exported.pending_avatar_media))!==exported.avatar_media_manifest_sha256)
    return fail('PROFILE_AVATAR_MANIFEST_MISMATCH');
  return Object.freeze({ok:true,rows:Object.freeze(rows),manifestSha256:sha256(JSON.stringify(rows))});
}

// Imports only verified linked profiles. Every copied image remains private and
// pending until a separate same-school moderator makes a new decision in FAM RU.
export function createProfileAvatarYdbImporter(sql,{mediaStore,onError=()=>{}}={}){
  if(typeof sql!=='function'||typeof sql.begin!=='function'||typeof mediaStore?.get!=='function'
      ||typeof mediaStore?.delete!=='function'||typeof onError!=='function')throw new TypeError('transactional YDB and private media storage are required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid profile avatar query result');return result[0];};
  const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
  async function cleanup(plan){
    const failures=[];
    for(const item of [...plan.rows].reverse())if(item.created){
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
  }
  return Object.freeze({async importBatch(exported){
    const plan=prepareProfileAvatarYdbImportPlan(exported);if(!plan.ok)return plan;
    let inserted=0,unchanged=0,completedChunks=0;
    try{
      const sourceProfiles=new Map(exported.stage_snapshots.map(entry=>[entry.profile.id,entry]));
      for(const item of plan.rows){
        const bytes=await mediaStore.get(item.image_key);
        if(!Buffer.isBuffer(bytes)||bytes.length!==item.target_byte_length||sha256(bytes)!==item.target_sha256)
          abort('PROFILE_AVATAR_PRIVATE_OBJECT_MISMATCH');
      }
      if(plan.rows.length===0)return Object.freeze({ok:true,code:'PROFILE_AVATAR_IMPORT_NOOP',inserted:0,unchanged:0,
        manifest_sha256:plan.manifestSha256,live_import_authorized:false});
      for(let offset=0;offset<plan.rows.length;offset+=PROFILE_AVATAR_IMPORT_CHUNK_SIZE){
        const chunk=plan.rows.slice(offset,offset+PROFILE_AVATAR_IMPORT_CHUNK_SIZE);
        const result=await sql.begin(async tx=>{
          let batchInserted=0,batchUnchanged=0;
          for(const item of chunk){
          const source=sourceProfiles.get(item.user_id);
          const mapped=mapLegacyProfileSnapshot(source.profile,source.authStatus,{
            schoolIds:[item.school_id],nowSeconds:source.authStatus.checkedAt});
          if(!mapped.ok||!mapped.link_eligible)abort('PROFILE_AVATAR_OWNER_NOT_VERIFIED');
          const version=legacyProfileStageDigest(mapped.profile,{linkEligible:true});
          const owner=rows(await tx`SELECT user_id,school_id,role,active,person_type,staff_verification_status
            FROM fam_user_profiles WHERE user_id = ${item.user_id} LIMIT 2;`);
          const link=rows(await tx`SELECT profile_version,issuer,subject FROM fam_legacy_migration_links
            WHERE user_id=${item.user_id} LIMIT 2;`);
          if(owner.length!==1||owner[0].school_id!==item.school_id||owner[0].active!==true
            ||owner[0].role!==source.profile.role||owner[0].person_type!==source.profile.person_type
            ||owner[0].staff_verification_status!==source.profile.staff_verification_status
            ||link.length!==1||link[0].profile_version!==version||link[0].issuer!=='https://login.yandex.ru'
            ||typeof link[0].subject!=='string'||!/^\d{1,40}$/.test(link[0].subject))
            abort('PROFILE_AVATAR_OWNER_NOT_VERIFIED');
          const pending=rows(await tx`SELECT id FROM fam_avatar_reviews WHERE user_id = ${item.user_id} AND status = 'pending' LIMIT 2;`);
          if(pending.length>1||(pending.length===1&&pending[0].id!==item.review_id))abort('PROFILE_AVATAR_PENDING_REVIEW_CONFLICT');
          const priorReview=rows(await tx`SELECT id,user_id,school_id,image_key,status,created_at,reviewed_by,reviewed_at
            FROM fam_avatar_reviews WHERE id = ${item.review_id} LIMIT 2;`);
          if(priorReview.length>1||(priorReview.length===1&&(
              priorReview[0].user_id!==item.user_id||priorReview[0].school_id!==item.school_id
              ||priorReview[0].image_key!==item.image_key||priorReview[0].status!=='pending'
              ||priorReview[0].reviewed_by!==''||priorReview[0].reviewed_at!==null)))abort('PROFILE_AVATAR_REVIEW_TARGET_CONFLICT');
          const priorMedia=rows(await tx`SELECT user_id,created_at,status,claim_token,claim_until FROM fam_pending_media
            WHERE object_key = ${item.image_key} LIMIT 2;`);
          if(priorMedia.length>1||(priorMedia.length===1&&(priorMedia[0].user_id!==item.user_id
              ||!['pending','linked'].includes(priorMedia[0].status))))abort('PROFILE_AVATAR_MEDIA_TARGET_CONFLICT');
          const listingRefs=await tx`SELECT id FROM fam_listings WHERE image_key = ${item.image_key} LIMIT 1;`;
          const ideaRefs=await tx`SELECT idea_id FROM fam_idea_images WHERE object_key = ${item.image_key} LIMIT 1;`;
          const avatarRefs=await tx`SELECT id FROM fam_avatar_reviews WHERE image_key = ${item.image_key} AND id != ${item.review_id} LIMIT 1;`;
          if([listingRefs,ideaRefs,avatarRefs].some(result=>rows(result).length))abort('PROFILE_AVATAR_MEDIA_REFERENCED');
          if(priorMedia.length===0){
            const created=toYdbTimestamp(item.created_at);
            await tx`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
              VALUES (${item.image_key},${item.user_id},Unwrap(CAST(${created} AS Timestamp)),'linked','',Unwrap(CAST(${created} AS Timestamp)));`;
          }else if(priorMedia[0].status==='pending'){
            const created=toYdbTimestamp(item.created_at);
            await tx`UPDATE fam_pending_media SET status='linked',claim_token='',claim_until=Unwrap(CAST(${created} AS Timestamp))
              WHERE object_key=${item.image_key} AND user_id=${item.user_id} AND status='pending';`;
          }
          if(priorReview.length===0){
            const created=toYdbTimestamp(item.created_at);
            await tx`INSERT INTO fam_avatar_reviews (id,user_id,school_id,image_key,status,created_at,reviewed_by,reviewed_at)
              VALUES (${item.review_id},${item.user_id},${item.school_id},${item.image_key},'pending',
                Unwrap(CAST(${created} AS Timestamp)),'',CAST(NULL AS Timestamp?));`;
            const confirmed=rows(await tx`SELECT id,user_id,school_id,image_key,status,created_at,reviewed_by,reviewed_at
              FROM fam_avatar_reviews WHERE id=${item.review_id} LIMIT 2;`);
            if(confirmed.length!==1||confirmed[0].user_id!==item.user_id||confirmed[0].school_id!==item.school_id
                ||confirmed[0].image_key!==item.image_key||confirmed[0].status!=='pending'
                ||confirmed[0].reviewed_by!==''||confirmed[0].reviewed_at!==null)throw Error('profile avatar postcondition failed');
            batchInserted++;
          }else batchUnchanged++;
          }
          return {inserted:batchInserted,unchanged:batchUnchanged};
        });
        inserted+=result.inserted;unchanged+=result.unchanged;completedChunks++;
      }
      return Object.freeze({ok:true,code:'PROFILE_AVATAR_IMPORT_DONE',inserted,unchanged,completed_chunks:completedChunks,
        manifest_sha256:plan.manifestSha256,live_import_authorized:false});
    }catch(error){
      // Earlier chunks are committed and must remain usable for exact retry.
      // Keep staged media when any chunk committed; cleanup would delete later
      // chunk objects and make resuming this signed manifest impossible.
      if(completedChunks>0){
        try{onError(error);}catch{}
        return Object.freeze({ok:false,code:errorCode(error)??'PROFILE_AVATAR_IMPORT_PARTIALLY_COMMITTED',
          committed_chunks:completedChunks,inserted,unchanged,resume_supported:true,
          manifest_sha256:plan.manifestSha256,live_import_authorized:false});
      }
      const leftovers=await cleanup(plan);
      try{onError(error);}catch{}
      return fail(leftovers.length?'PROFILE_AVATAR_CLEANUP_REQUIRED':errorCode(error)??'PROFILE_AVATAR_IMPORT_ROLLED_BACK');
    }
  }});
}
