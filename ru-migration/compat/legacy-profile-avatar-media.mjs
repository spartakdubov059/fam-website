import {createHash} from 'node:crypto';

const MAX_SOURCE_BYTES=2*1024*1024,MAX_BATCH_BYTES=64*1024*1024,MAX_PROFILES=500;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const TYPES=Object.freeze({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'});
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const sha256=value=>createHash('sha256').update(value).digest('hex');
const uuidFromHash=value=>`${value.slice(0,8)}-${value.slice(8,12)}-4${value.slice(13,16)}-8${value.slice(17,20)}-${value.slice(20,32)}`;
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));

function parseSourceReference(profile,sourceOrigin){
  if(typeof profile?.id!=='string'||!UUID.test(profile.id)||typeof profile.avatar_url!=='string'||!profile.avatar_url)return null;
  let url;
  try{url=new URL(profile.avatar_url);}catch{return null;}
  if(url.protocol!=='https:'||url.origin!==sourceOrigin||url.username||url.password||url.search||url.hash||url.pathname.includes('%'))return null;
  const prefix='/storage/v1/object/public/avatars/';
  if(!url.pathname.startsWith(prefix))return null;
  const key=url.pathname.slice(prefix.length),parts=key.split('/');
  if(parts.length<2||parts.length>12||parts[0].toLowerCase()!==profile.id.toLowerCase()
      ||parts.some(part=>!part||part==='.'||part==='..'||part.length>160||!/^[a-z0-9._-]+$/i.test(part)))return null;
  const extension=parts.at(-1).split('.').at(-1).toLowerCase();
  if(!Object.hasOwn(TYPES,extension))return null;
  return {ownerId:profile.id.toLowerCase(),key,contentType:TYPES[extension]};
}

function validateOrigin(value){
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash
      &&url.pathname==='/'?url.origin:null;}catch{return null;}
}

// Reconciles only owner-folder public avatars from the configured Supabase project.
// The injected reader must not follow redirects or fetch any URL other than the supplied bucket/key.
// Bytes go to a private pending-media store and are queued for fresh RU moderation after account linking.
export async function mapLegacyProfileAvatarBatch(profiles,{sourceOrigin,readSourceObject,mediaStore,migrationAt,
  maxBytes=MAX_SOURCE_BYTES,maxTotalBytes=MAX_BATCH_BYTES}={}){
  const origin=validateOrigin(sourceOrigin);
  if(!Array.isArray(profiles)||profiles.length>MAX_PROFILES||!origin||typeof readSourceObject!=='function'
      ||typeof mediaStore?.put!=='function'||typeof mediaStore?.get!=='function'||typeof mediaStore?.delete!=='function'
      ||typeof migrationAt!=='string'||!Number.isFinite(Date.parse(migrationAt))
      ||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_SOURCE_BYTES
      ||!Number.isSafeInteger(maxTotalBytes)||maxTotalBytes<1||maxTotalBytes>MAX_BATCH_BYTES)return fail('INVALID_PROFILE_AVATAR_INPUT');
  const ids=new Set(),migratedProfiles=[],pendingAvatarMedia=[],uploaded=[];let totalBytes=0;
  try{
    for(const profile of profiles){
      if(!profile||typeof profile!=='object'||Array.isArray(profile)||typeof profile.id!=='string'||!UUID.test(profile.id)
          ||typeof profile.school_id!=='string'||!profile.school_id.trim()||profile.school_id.length>128
          ||!(profile.avatar_url===null||typeof profile.avatar_url==='string')||ids.has(profile.id))throw Error('invalid profile avatar row');
      ids.add(profile.id);
      if(profile.avatar_url===null||profile.avatar_url===''){migratedProfiles.push(Object.freeze({...profile}));continue;}
      const source=parseSourceReference(profile,origin);if(!source)throw Error('invalid avatar source reference');
      const first=await readSourceObject({bucket:'avatars',key:source.key,userId:source.ownerId});
      const second=await readSourceObject({bucket:'avatars',key:source.key,userId:source.ownerId});
      if(!exact(first,['bytes','contentType'])||!exact(second,['bytes','contentType'])
          ||!Buffer.isBuffer(first.bytes)||!Buffer.isBuffer(second.bytes)
          ||first.bytes.length<1||first.bytes.length>maxBytes||second.bytes.length!==first.bytes.length
          ||first.contentType!==source.contentType||second.contentType!==source.contentType
          ||sha256(first.bytes)!==sha256(second.bytes))throw Error('avatar source changed or invalid');
      totalBytes+=first.bytes.length;if(totalBytes>maxTotalBytes)throw Error('avatar batch exceeds byte limit');
      const sourceSha256=sha256(first.bytes),sourceKeySha256=sha256(Buffer.from(source.key,'utf8'));
      const idempotencyKey=sha256(Buffer.from(`fam-ru-profile-avatar-media-v1:${source.ownerId}:${sourceKeySha256}:${sourceSha256}`)).slice(0,32);
      const reviewId=uuidFromHash(sha256(Buffer.from(`fam-ru-profile-avatar-review-v1:${source.ownerId}:${sourceKeySha256}:${sourceSha256}`)));
      const imageId=uuidFromHash(idempotencyKey),imageKey=`pending/${source.ownerId}/${imageId}.webp`;
      const stored=await mediaStore.put({userId:source.ownerId,bytes:Buffer.from(first.bytes),contentType:first.contentType,
        maxBytes,idempotencyKey,sourceSha256});
      if(!stored||stored.key!==imageKey||stored.contentType!=='image/webp'||!Number.isSafeInteger(stored.bytes)
          ||stored.bytes<1||stored.bytes>2*1024*1024||!HASH.test(stored.sha256||'')||stored.sourceSha256!==sourceSha256)
        throw Error('private avatar write receipt invalid');
      if(stored.created===true)uploaded.push(imageKey);
      const readback=await mediaStore.get(imageKey);
      if(!Buffer.isBuffer(readback)||readback.length!==stored.bytes||sha256(readback)!==stored.sha256)
        throw Error('private avatar readback mismatch');
      pendingAvatarMedia.push(Object.freeze({review_id:reviewId,user_id:source.ownerId,school_id:profile.school_id,
        image_key:imageKey,source_key_sha256:sourceKeySha256,source_sha256:sourceSha256,target_sha256:stored.sha256,
        byte_length:first.bytes.length,target_byte_length:stored.bytes,created:stored.created===true,created_at:migrationAt}));
      migratedProfiles.push(Object.freeze({...profile,avatar_url:''}));
    }
  }catch{
    const cleanupFailures=[];
    for(const key of uploaded.reverse())try{await mediaStore.delete(key);}catch{cleanupFailures.push(key);}
    return fail(cleanupFailures.length?'PROFILE_AVATAR_CLEANUP_REQUIRED':'PROFILE_AVATAR_RECONCILIATION_FAILED');
  }
  migratedProfiles.sort((a,b)=>a.id.localeCompare(b.id));pendingAvatarMedia.sort((a,b)=>a.review_id.localeCompare(b.review_id));
  return Object.freeze({ok:true,code:'PROFILE_AVATAR_MEDIA_READY',profiles:Object.freeze(migratedProfiles),
    pending_avatar_media:Object.freeze(pendingAvatarMedia),source_avatar_count:pendingAvatarMedia.length,
    media_manifest_sha256:sha256(JSON.stringify(pendingAvatarMedia)),live_import_authorized:false});
}
