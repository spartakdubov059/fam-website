import { createHash } from 'node:crypto';
import { canTransferLegacyAvatar } from './legacy-avatar-eligibility.mjs';
import { mapLegacyProfileSnapshot } from '../app/backend/services/legacy-profile-migration.mjs';
import { mapLegacyProfileAvatarBatch } from './legacy-profile-avatar-media.mjs';

const PROFILE_FIELDS=Object.freeze(['id','school_id','role','first_name','last_name','class_name','city','avatar_url',
  'person_type','staff_position','staff_verification_status']);
const ROW_FIELDS=Object.freeze([...PROFILE_FIELDS,'auth_id','deleted_at','banned_until','is_anonymous']);
const TIME=column=>`CASE WHEN ${column} IS NULL THEN NULL ELSE to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END`;
const SQL=`SELECT p.id,p.school_id,p.role,p.first_name,p.last_name,p.class_name,p.city,p.avatar_url,p.person_type,
  p.staff_position,p.staff_verification_status,u.id AS auth_id,${TIME('u.deleted_at')} AS deleted_at,
  ${TIME('u.banned_until')} AS banned_until,u.is_anonymous
  FROM public.profiles p LEFT JOIN auth.users u ON u.id=p.id
  WHERE ($1::uuid IS NULL OR p.id > $1::uuid) ORDER BY p.id ASC LIMIT $2`;
// The reverse direction matters too. An auth identity without a profile must
// receive an explicit disposition before a complete account export is accepted.
const AUTH_ORPHANS=`SELECT EXISTS (SELECT 1 FROM auth.users u
  WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=u.id)) AS has_orphans`;
// Only minimal status evidence is hashed in PostgreSQL. Credentials and
// identity metadata never leave the source.
const AUTH_ORPHAN_ROWS=`SELECT u.id::text AS source_id,
  encode(sha256(convert_to(jsonb_build_array(u.id::text,${TIME('u.deleted_at')},
    ${TIME('u.banned_until')},u.is_anonymous)::text,'UTF8')),'hex') AS source_sha256
  FROM auth.users u WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=u.id)
  ORDER BY u.id LIMIT 10001`;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const MAX_AVATAR_EXPORT_BYTES=64*1024*1024,AVATAR_EXPORT_CHUNK_SIZE=500;
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const digest=rows=>createHash('sha256').update(JSON.stringify(['fam-ru-legacy-profile-source-v1',rows])).digest('hex');
const mediaDigest=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX=/^[a-f0-9]{64}$/;
// Binds a decision to the exact source reference without exporting the URL.
export const deferredAvatarSourceDigest=profile=>mediaDigest(['fam-ru-deferred-avatar-v1',profile.id,profile.avatar_url]);

async function reviewDeferredAvatars(profiles,decisions,verify){
  if(!Array.isArray(decisions)||decisions.length!==profiles.length||typeof verify!=='function')return null;
  const byId=new Map(),receipts=[];
  for(const d of decisions){
    if(!exact(d,['user_id','source_sha256','disposition','reviewed_by','reason_code','archive_receipt'])
      ||!UUID.test(d.user_id)||!UUID.test(d.reviewed_by)||!HEX.test(d.source_sha256)||byId.has(d.user_id)
      ||!['restricted_archive','exclude'].includes(d.disposition)
      ||(d.disposition==='restricted_archive'?(d.reason_code!=='preserve_for_review'||!HEX.test(d.archive_receipt))
        :(!['account_deleted','legal_exclusion'].includes(d.reason_code)||d.archive_receipt!==null)))return null;
    byId.set(d.user_id,d);
  }
  for(const profile of profiles){
    const decision=byId.get(profile.id);
    if(!decision||decision.source_sha256!==deferredAvatarSourceDigest(profile))return null;
    // The caller must independently verify reviewer authority and the archive
    // receipt or approved exclusion. A supplied hash alone is insufficient.
    try{if(await verify(Object.freeze({...decision}))!==true)return null;}catch{return null;}
    receipts.push(Object.freeze({...decision}));
  }
  return receipts.sort((a,b)=>a.user_id.localeCompare(b.user_id));
}
const sourceError=code=>Object.assign(new Error(code),{sourceCode:code});

async function reviewOrphanAccounts(client,review){
  if(!Array.isArray(review?.decisions)||typeof review.verifyArchiveReceipt!=='function')
    throw sourceError('PROFILE_AUTH_WITHOUT_PROFILE');
  const result=await client.query(AUTH_ORPHAN_ROWS);
  if(!Array.isArray(result?.rows)||result.rows.length>10000||!result.rows.length
      ||result.rows.length!==review.decisions.length)throw sourceError('PROFILE_AUTH_REVIEW_REQUIRED');
  const decisions=new Map();
  for(const d of review.decisions){
    if(!exact(d,['source_id','source_sha256','reviewed_by','archive_receipt'])
      ||!UUID.test(d.source_id)||!HEX.test(d.source_sha256)||!UUID.test(d.reviewed_by)
      ||!HEX.test(d.archive_receipt)||decisions.has(d.source_id))throw sourceError('PROFILE_AUTH_REVIEW_REQUIRED');
    decisions.set(d.source_id,d);
  }
  const receipts=[];let previous='';
  for(const row of result.rows){
    if(!exact(row,['source_id','source_sha256'])||!UUID.test(row.source_id)||!HEX.test(row.source_sha256)
      ||row.source_id<=previous)throw sourceError('PROFILE_AUTH_REVIEW_REQUIRED');
    previous=row.source_id;
    const d=decisions.get(row.source_id);
    if(!d||d.source_sha256!==row.source_sha256)throw sourceError('PROFILE_AUTH_REVIEW_REQUIRED');
    // The verifier must authenticate the reviewer and read back the encrypted
    // archive containing this exact source evidence. A supplied hash is insufficient.
    let verified=false;
    try{verified=await review.verifyArchiveReceipt(Object.freeze({...d,source_table:'auth.users'}))===true;}catch{}
    if(!verified)throw sourceError('PROFILE_AUTH_ARCHIVE_PROOF_REQUIRED');
    receipts.push(Object.freeze({...d}));
  }
  return Object.freeze(receipts);
}
const profileDigest=(rows,receipts)=>receipts?.length
  ?mediaDigest(['fam-ru-profile-snapshot-v2',rows,receipts]):digest(rows);

async function readProfilePages(query,{pageSize,maxRows}){
  const rows=[];let after=null;
  for(;;){
    let result;
    try{result=await query(SQL,[after,pageSize]);}catch{throw sourceError('PROFILE_SOURCE_READ_FAILED');}
    if(!result||!Array.isArray(result.rows)||result.rows.length>pageSize)throw sourceError('PROFILE_SOURCE_PAGE_INVALID');
    if(rows.length+result.rows.length>maxRows)throw sourceError('PROFILE_SOURCE_TOO_LARGE');
    if(!result.rows.length)break;
    for(const row of result.rows){
      if(!exact(row,ROW_FIELDS)||typeof row.id!=='string'||(after!==null&&row.id<=after)
          ||(rows.length&&row.id<=rows.at(-1).id))throw sourceError('PROFILE_SOURCE_PAGINATION_INVALID');
      if(row.auth_id!==row.id)throw sourceError('PROFILE_AUTH_USER_MISSING');
      rows.push(row);
    }
    after=rows.at(-1).id;if(result.rows.length<pageSize)break;
  }
  return rows;
}

// Selects only allowlisted profile columns plus the three auth status fields
// needed to decide whether an account is active and eligible for linking.
// It never selects email, credentials, tokens, identity JSON, or user metadata.
export function createPostgresLegacyProfileSnapshotReader(pool){
  if(typeof pool?.connect!=='function')throw new TypeError('read-only PostgreSQL pool required');
  return Object.freeze({async readSnapshot({pageSize=100,maxRows=10000,orphanAccountReview}={}){
    if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
        ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_PROFILE_EXPORT_CONFIG');
    let client,inTransaction=false;
    try{
      client=await pool.connect();
      if(typeof client?.query!=='function'||typeof client?.release!=='function')return fail('PROFILE_SOURCE_READ_FAILED');
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');inTransaction=true;
      const authCoverage=await client.query(AUTH_ORPHANS);
      if(!Array.isArray(authCoverage?.rows)||authCoverage.rows.length!==1
          ||typeof authCoverage.rows[0]?.has_orphans!=='boolean')throw sourceError('PROFILE_AUTH_COVERAGE_INVALID');
      const receipts=authCoverage.rows[0].has_orphans?await reviewOrphanAccounts(client,orphanAccountReview):[];
      if(!receipts.length&&orphanAccountReview?.decisions?.length)throw sourceError('PROFILE_AUTH_REVIEW_REQUIRED');
      const rows=await readProfilePages(client.query.bind(client),{pageSize,maxRows});
      await client.query('COMMIT');inTransaction=false;
      return Object.freeze({ok:true,rows:Object.freeze(rows),snapshotDigest:profileDigest(rows,receipts),
        ...(receipts.length?{authOrphanReceipts:receipts}:{})});
    }catch(error){
      if(inTransaction)try{await client.query('ROLLBACK');}catch{/* release still runs */}
      return fail(error?.sourceCode??'PROFILE_SOURCE_READ_FAILED');
    }finally{try{client?.release?.();}catch{/* connection owner handles discard */}}
  }});
}

function validSnapshot(snapshot){
  const receipts=snapshot?.authOrphanReceipts;
  const profileIds=new Set(Array.isArray(snapshot?.rows)?snapshot.rows.map(row=>row?.id):[]);
  const fields=receipts===undefined?['ok','rows','snapshotDigest']:['ok','rows','snapshotDigest','authOrphanReceipts'];
  return exact(snapshot,fields)&&snapshot.ok===true&&Array.isArray(snapshot.rows)
    &&snapshot.rows.length<=10000&&snapshot.rows.every(row=>exact(row,ROW_FIELDS))
    &&(receipts===undefined||(Array.isArray(receipts)&&receipts.length>0&&receipts.length<=10000
      &&receipts.every((r,i)=>exact(r,['source_id','source_sha256','reviewed_by','archive_receipt'])
        &&UUID.test(r.source_id)&&HEX.test(r.source_sha256)&&UUID.test(r.reviewed_by)&&HEX.test(r.archive_receipt)
        &&!profileIds.has(r.source_id)
        &&(i===0||receipts[i-1].source_id<r.source_id))))
    &&typeof snapshot.snapshotDigest==='string'&&/^[a-f0-9]{64}$/.test(snapshot.snapshotDigest)
    &&profileDigest(snapshot.rows,receipts)===snapshot.snapshotDigest;
}

export async function exportLegacyProfiles({snapshotReader,schoolIds,nowSeconds=()=>Math.floor(Date.now()/1000),
  pageSize=100,maxRows=10000,avatarMedia,deferredAvatarDecisions,verifyDeferredAvatarDecision,orphanAccountReview}={}){
  if(typeof snapshotReader?.readSnapshot!=='function'||!Array.isArray(schoolIds)||schoolIds.length===0
      ||typeof nowSeconds!=='function'||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>500
      ||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>10000)return fail('INVALID_PROFILE_EXPORT_CONFIG');
  let first,second;
  try{
    first=await snapshotReader.readSnapshot({pageSize,maxRows,orphanAccountReview});
    if(!first?.ok)return fail(first?.code??'PROFILE_SOURCE_READ_FAILED');
    second=await snapshotReader.readSnapshot({pageSize,maxRows,orphanAccountReview});
    if(!second?.ok)return fail(second?.code??'PROFILE_SOURCE_READ_FAILED');
  }catch{return fail('PROFILE_SOURCE_READ_FAILED');}
  if(!validSnapshot(first)||!validSnapshot(second))return fail('INVALID_PROFILE_SOURCE_SNAPSHOT');
  if(first.snapshotDigest!==second.snapshotDigest)return fail('PROFILE_SOURCE_CHANGED_DURING_EXPORT');
  const checkedAt=nowSeconds();
  if(!Number.isSafeInteger(checkedAt)||checkedAt<0)return fail('INVALID_PROFILE_EXPORT_CONFIG');
  const stageSnapshots=[],transferableAvatarProfiles=[],deferredAvatarProfiles=[];let authorityReviewRequiredCount=0,sourceAvatarCount=0,avatarCount=0;
  for(let index=0;index<second.rows.length;index++){
    const row=second.rows[index];
    if(row.auth_id!==row.id)return {...fail('PROFILE_AUTH_USER_MISSING'),row_index:index};
    const profile=Object.fromEntries(PROFILE_FIELDS.map(field=>[field,row[field]]));
    const hasAvatar=profile.avatar_url!==null&&profile.avatar_url!=='';
    if(hasAvatar)sourceAvatarCount++;
    const authorityReviewRequired=profile.role!=='student'||profile.person_type!=='student'
      ||profile.staff_verification_status!=='not_required'||(profile.staff_position!==null&&profile.staff_position!=='');
    if(authorityReviewRequired)authorityReviewRequiredCount++;
    const authStatus={deletedAt:row.deleted_at,bannedUntil:row.banned_until,isAnonymous:row.is_anonymous,checkedAt};
    const mapped=mapLegacyProfileSnapshot(hasAvatar?{...profile,avatar_url:''}:profile,authStatus,{schoolIds,nowSeconds:checkedAt});
    if(!mapped.ok)return Object.freeze({...fail(mapped.code),row_index:index});
    const transferableAvatar=hasAvatar&&mapped.link_eligible&&canTransferLegacyAvatar(profile,authStatus);
    if(transferableAvatar){avatarCount++;transferableAvatarProfiles.push(profile);}
    else if(hasAvatar)deferredAvatarProfiles.push(profile);
    const stagedProfile=hasAvatar?Object.freeze({...profile,avatar_url:''}):Object.freeze(profile);
    stageSnapshots.push(Object.freeze({profile:stagedProfile,authStatus:Object.freeze(authStatus),authorityReviewRequired}));
  }
  // Resolve every deferred image before copying any objects. Never silently
  // remove a source reference merely because its account cannot be linked.
  const deferredReceipts=deferredAvatarProfiles.length
    ?await reviewDeferredAvatars(deferredAvatarProfiles,deferredAvatarDecisions,verifyDeferredAvatarDecision):[];
  if(!deferredReceipts)return fail('DEFERRED_AVATAR_REVIEW_REQUIRED');
  let pendingAvatarMedia=[];
  let avatarMediaManifestSha256=mediaDigest([]);
  if(avatarCount){
    if(!avatarMedia)return fail('AVATAR_RECONCILIATION_REQUIRED');
    const totalLimit=Math.min(Number.isSafeInteger(avatarMedia.maxTotalBytes)?avatarMedia.maxTotalBytes:MAX_AVATAR_EXPORT_BYTES,
      MAX_AVATAR_EXPORT_BYTES);
    let copiedBytes=0;const createdKeys=[];
    for(let offset=0;offset<transferableAvatarProfiles.length;offset+=AVATAR_EXPORT_CHUNK_SIZE){
      const remaining=totalLimit-copiedBytes;
      if(remaining<1){
        const failures=[];
        for(const key of createdKeys.reverse())try{await avatarMedia.mediaStore.delete(key);}catch{failures.push(key);}
        return fail(failures.length?'PROFILE_AVATAR_CLEANUP_REQUIRED':'PROFILE_AVATAR_BATCH_LIMIT_EXCEEDED');
      }
      const chunk=transferableAvatarProfiles.slice(offset,offset+AVATAR_EXPORT_CHUNK_SIZE);
      const media=await mapLegacyProfileAvatarBatch(chunk,{
        ...avatarMedia,maxTotalBytes:Math.min(remaining,MAX_AVATAR_EXPORT_BYTES),
        migrationAt:new Date(checkedAt*1000).toISOString(),
      });
      if(!media.ok){
        const failures=[];
        for(const key of createdKeys.reverse())try{await avatarMedia.mediaStore.delete(key);}catch{failures.push(key);}
        return fail(failures.length?'PROFILE_AVATAR_CLEANUP_REQUIRED':media.code);
      }
      pendingAvatarMedia.push(...media.pending_avatar_media);
      for(const item of media.pending_avatar_media){
        copiedBytes+=item.byte_length;
        if(item.created)createdKeys.push(item.image_key);
      }
    }
    pendingAvatarMedia.sort((a,b)=>a.review_id.localeCompare(b.review_id));
    avatarMediaManifestSha256=mediaDigest(pendingAvatarMedia);
  }
  return Object.freeze({ok:true,code:'LEGACY_PROFILES_EXPORTED',source_table:'public.profiles',auth_status_source:'auth.users',
    row_count:stageSnapshots.length,authority_review_required_count:authorityReviewRequiredCount,avatar_count:avatarCount,
    source_avatar_count:sourceAvatarCount,avatar_deferred_count:sourceAvatarCount-avatarCount,
    deferred_avatar_receipts:Object.freeze(deferredReceipts),deferred_avatar_manifest_sha256:mediaDigest(deferredReceipts),
    auth_orphan_archive_receipts:Object.freeze([...(second.authOrphanReceipts??[])]),
    auth_orphan_archive_manifest_sha256:mediaDigest(second.authOrphanReceipts??[]),
    source_digest:second.snapshotDigest,stage_manifest_sha256:mediaDigest(stageSnapshots),stage_snapshots:Object.freeze(stageSnapshots),
    pending_avatar_media:Object.freeze([...pendingAvatarMedia]),avatar_media_manifest_sha256:avatarMediaManifestSha256,
    live_import_authorized:false});
}
