import {createHash} from 'node:crypto';

// Copies only owner-scoped pending avatar bytes and rebuilds a fresh manual
// review request. It has no source client and never approves or publishes media.
const QUEUE_FIELDS=Object.freeze(['id','user_id','image_path','status','attempts','next_attempt_at','locked_until',
  'last_reason_code','last_reason','created_at','updated_at']);
const PROFILE_FIELDS=Object.freeze(['id','school_id','pending_avatar_request_id']);
const REVIEW_FIELDS=Object.freeze(['queue_id','source_sha256','decision','reason_code','reviewed_by','reviewed_at']);
const ACTIVE_QUEUE_STATES=new Set(['queued','retry','processing','manual_review']);
const ALL_QUEUE_STATES=new Set([...ACTIVE_QUEUE_STATES,'approved','rejected','failed','superseded']);
const EXCLUDE_REASONS=new Set(['stale_not_current','terminal_queue_state','privacy_exclusion']);
const MIME_TYPES=new Set(['image/jpeg','image/png','image/webp']);
const MAX_SOURCE_BYTES=5*1024*1024,MAX_TOTAL_BYTES=128*1024*1024,MAX_ROWS=10000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
const sha256=value=>createHash('sha256').update(value).digest('hex');
const validTimestamp=value=>typeof value==='string'
  &&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  &&Number.isFinite(Date.parse(value));
const timestampMicros=value=>{
  const match=/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match||!validTimestamp(value))return null;
  const day=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==match[1])return null;
  const fraction=(match[3]??'').padEnd(6,'0');
  return BigInt(Date.parse(value))*1000n+BigInt(fraction.slice(3));
};
const keyDigest=key=>sha256(Buffer.from(key,'utf8'));
const expectedImageKey=(userId,queueId)=>{
  const token=sha256(Buffer.from(`fam-ru-avatar-review-v1:${queueId}`)).slice(0,32);
  const imageId=`${token.slice(0,8)}-${token.slice(8,12)}-4${token.slice(13,16)}-8${token.slice(17,20)}-${token.slice(20,32)}`;
  return `pending/${userId}/${imageId}.webp`;
};

export function legacyAvatarQueueDigest(row){
  if(!exact(row,QUEUE_FIELDS))throw new TypeError('invalid legacy avatar queue row');
  return sha256(JSON.stringify(QUEUE_FIELDS.map(field=>row[field])));
}

function parseAvatarQueuePath(row){
  if(typeof row.user_id!=='string'||!UUID.test(row.user_id)||typeof row.image_path!=='string'||row.image_path.length>512)return null;
  const pattern=new RegExp(`^${row.user_id}/avatar_${row.user_id}_[a-z0-9-]{1,50}\\.(?:jpg|png|webp)$`,'i');
  return pattern.test(row.image_path)?{bucket:'avatars-pending',key:row.image_path}:null;
}

function validateQueueRow(row){
  return exact(row,QUEUE_FIELDS)&&UUID.test(row.id)&&UUID.test(row.user_id)&&parseAvatarQueuePath(row)
    &&ALL_QUEUE_STATES.has(row.status)&&Number.isSafeInteger(row.attempts)&&row.attempts>=0
    &&validTimestamp(row.next_attempt_at)&&(row.locked_until===null||validTimestamp(row.locked_until))
    &&(row.last_reason_code===null||(typeof row.last_reason_code==='string'&&row.last_reason_code.length<=80))
    &&(row.last_reason===null||(typeof row.last_reason==='string'&&row.last_reason.length<=180))
    &&validTimestamp(row.created_at)&&validTimestamp(row.updated_at)
    &&timestampMicros(row.updated_at)>=timestampMicros(row.created_at);
}

function prepareReviewManifest(queueRows,profiles,reviewManifest){
  if(!Array.isArray(reviewManifest)||reviewManifest.length!==queueRows.length)return null;
  const profileById=new Map();
  for(const profile of profiles){
    if(!exact(profile,PROFILE_FIELDS)||!UUID.test(profile.id)||typeof profile.school_id!=='string'
        ||!profile.school_id.trim()||profile.school_id.length>128
        ||(profile.pending_avatar_request_id!==null&&!UUID.test(profile.pending_avatar_request_id))
        ||profileById.has(profile.id))return null;
    profileById.set(profile.id,profile);
  }
  const reviews=new Map();
  for(const review of reviewManifest){
    if(!exact(review,REVIEW_FIELDS)||!UUID.test(review.queue_id)||!HASH.test(review.source_sha256)
        ||!['retain','exclude'].includes(review.decision)||!UUID.test(review.reviewed_by)
        ||!validTimestamp(review.reviewed_at)||reviews.has(review.queue_id)
        ||(review.decision==='retain'&&review.reason_code!==null)
        ||(review.decision==='exclude'&&!EXCLUDE_REASONS.has(review.reason_code)))return null;
    reviews.set(review.queue_id,review);
  }
  const receipts=[],excluded=[],reviewRows=[],mediaRows=[],integrityRows=[],usedUsers=new Set();
  for(const row of queueRows){
    const profile=profileById.get(row.user_id),review=reviews.get(row.id);
    if(!profile||!review||review.source_sha256!==legacyAvatarQueueDigest(row)
        ||timestampMicros(review.reviewed_at)<timestampMicros(row.created_at))return null;
    const current=profile.pending_avatar_request_id===row.id;
    if(review.decision==='exclude'){
      if(review.reason_code==='stale_not_current'&&current)return null;
      if(review.reason_code==='terminal_queue_state'&&ACTIVE_QUEUE_STATES.has(row.status))return null;
      excluded.push(Object.freeze({source_id:row.id,reason_code:review.reason_code}));
      receipts.push(Object.freeze({source_id:row.id,user_id:row.user_id,school_id:profile.school_id,
        source_status:row.status,created_at:row.created_at,source_sha256:review.source_sha256,
        current_request_match:current,decision:'exclude'}));
      continue;
    }
    if(!current||!ACTIVE_QUEUE_STATES.has(row.status)||usedUsers.has(row.user_id))return null;
    usedUsers.add(row.user_id);
    receipts.push(Object.freeze({source_id:row.id,user_id:row.user_id,school_id:profile.school_id,
      source_status:row.status,created_at:row.created_at,source_sha256:review.source_sha256,
      current_request_match:true,decision:'retain'}));
  }
  if(reviews.size!==queueRows.length)return null;
  return {profileById,reviewById:reviews,receipts,excluded,reviewRows,mediaRows,integrityRows};
}

// Every source row needs a digest-bound retain/exclude decision. Retained
// requests must still be the profile's current pending request. Old leases,
// retry counters, reasons and automatic decisions are discarded.
export async function mapLegacyAvatarQueueWithMedia(queueRows,{profiles,reviewManifest,readSourceObject,mediaStore}={}){
  if(!Array.isArray(queueRows)||queueRows.length===0||queueRows.length>MAX_ROWS||!Array.isArray(profiles))
    return fail('INVALID_AVATAR_QUEUE_INPUT');
  if(queueRows.some(row=>!validateQueueRow(row))||new Set(queueRows.map(row=>row.id)).size!==queueRows.length)
    return fail('INVALID_AVATAR_QUEUE_ROW');
  const manifest=prepareReviewManifest(queueRows,profiles,reviewManifest);
  if(!manifest)return fail('AVATAR_REVIEW_MANIFEST_REQUIRED');
  const retained=queueRows.filter(row=>manifest.reviewById.get(row.id).decision==='retain');
  if(retained.length&&(typeof readSourceObject!=='function'||typeof mediaStore?.put!=='function'
      ||typeof mediaStore?.get!=='function'||typeof mediaStore?.delete!=='function'))
    return fail('INVALID_AVATAR_QUEUE_INPUT');
  const uploaded=[];let totalBytes=0;
  try{
    for(const source of retained){
      const sourceRef=parseAvatarQueuePath(source);
      const object=await readSourceObject({bucket:sourceRef.bucket,key:sourceRef.key,userId:source.user_id});
      if(!object||!exact(object,['bytes','contentType'])||!Buffer.isBuffer(object.bytes)
          ||object.bytes.length<1||object.bytes.length>MAX_SOURCE_BYTES||!MIME_TYPES.has(object.contentType))
        throw Error('invalid source avatar bytes');
      totalBytes+=object.bytes.length;if(totalBytes>MAX_TOTAL_BYTES)throw Error('avatar batch exceeds byte limit');
      const sourceSha256=sha256(object.bytes),targetKey=expectedImageKey(source.user_id,source.id);
      const idempotencyKey=sha256(Buffer.from(`fam-ru-avatar-review-v1:${source.id}`)).slice(0,32);
      const stored=await mediaStore.put({userId:source.user_id,bytes:object.bytes,contentType:object.contentType,
        maxBytes:MAX_SOURCE_BYTES,idempotencyKey,sourceSha256});
      if(!stored||stored.key!==targetKey||stored.contentType!=='image/webp'||!Number.isSafeInteger(stored.bytes)
          ||stored.bytes<1||stored.bytes>2*1024*1024||!HASH.test(stored.sha256)||stored.sourceSha256!==sourceSha256)
        throw Error('invalid stored avatar object');
      uploaded.push({key:stored.key,created:stored.created===true});
      if(stored.readbackVerified!==true){
        const readback=await mediaStore.get(stored.key);
        if(!Buffer.isBuffer(readback)||readback.length!==stored.bytes||sha256(readback)!==stored.sha256)
          throw Error('target avatar readback mismatch');
      }
      const profile=manifest.profileById.get(source.user_id);
      manifest.reviewRows.push(Object.freeze({id:source.id,user_id:source.user_id,school_id:profile.school_id,
        image_key:stored.key,status:'pending',created_at:source.created_at,reviewed_by:'',reviewed_at:null}));
      manifest.mediaRows.push(Object.freeze({object_key:stored.key,user_id:source.user_id,created_at:source.created_at,
        status:'linked',claim_token:'',claim_until:source.created_at}));
      manifest.integrityRows.push(Object.freeze({review_id:source.id,user_id:source.user_id,image_key:stored.key,
        source_key_sha256:keyDigest(sourceRef.key),source_sha256:sourceSha256,target_sha256:stored.sha256,
        byte_length:stored.bytes,created:stored.created===true}));
    }
    const order=(a,b)=>a.id.localeCompare(b.id);
    manifest.reviewRows.sort(order);manifest.mediaRows.sort((a,b)=>a.object_key.localeCompare(b.object_key));
    manifest.integrityRows.sort((a,b)=>a.review_id.localeCompare(b.review_id));
    manifest.receipts.sort((a,b)=>a.source_id.localeCompare(b.source_id));
    manifest.excluded.sort((a,b)=>a.source_id.localeCompare(b.source_id));
    const decisions=reviewManifest.map(row=>Object.freeze({...row})).sort((a,b)=>a.queue_id.localeCompare(b.queue_id));
    return Object.freeze({ok:true,code:'AVATAR_REVIEW_MAPPING_READY',live_import_authorized:false,
      reviews:Object.freeze(manifest.reviewRows),pending_media:Object.freeze(manifest.mediaRows),
      integrity:Object.freeze(manifest.integrityRows),source_receipts:Object.freeze(manifest.receipts),
      review_manifest:Object.freeze(decisions),excluded:Object.freeze(manifest.excluded)});
  }catch{
    const leftovers=[];
    for(const item of uploaded.reverse())if(item.created)try{await mediaStore.delete(item.key);}catch{leftovers.push(item);}
    return Object.freeze({...fail(leftovers.length?'AVATAR_MEDIA_CLEANUP_REQUIRED':'AVATAR_MEDIA_TRANSFER_FAILED'),
      orphaned_object_count:leftovers.length});
  }
}
