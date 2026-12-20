import { createHash, createHmac } from 'node:crypto';

// Offline listing field mapper. It never reads source rows or authorizes import.
// Ambiguous authority, moderation, city and media states remain explicit blockers.
const FIELDS=Object.freeze(['id','user_id','title','category','description','price_text','status','created_at',
  'image_url','city','school_id','is_event','max_seats','event_date','event_time','event_type','moderation_status','photo_status']);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CATEGORIES=new Set(['Вещи','Услуги','Творчество','Учёба','Мероприятия']);
const EVENT_TYPES=new Set(['open','request','limited']);
const IMAGE_MIME_TYPES=new Set(['image/jpeg','image/png','image/webp']);
const MAX_SOURCE_IMAGE_BYTES=5*1024*1024;
const MAX_LISTING_IMAGE_TOTAL_BYTES=128*1024*1024;
const UUID_PART=UUID.source.slice(1,-1);
const LISTING_QUEUE_STATES=new Set(['queued','processing','retry','approved','rejected','manual_review','failed']);
const LISTING_QUEUE_PROJECTION=Object.freeze(['listing_id','user_id','image_path','status','created_at']);
const hasControlCharacters=value=>[...value].some(character=>{const code=character.codePointAt(0);return code<0x20||code===0x7f;});
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));

function validTimestamp(value){
  if(typeof value!=='string')return false;
  const match=TIMESTAMP.exec(value);
  if(!match)return false;
  const day=new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(Date.parse(value))&&Number.isFinite(day.getTime())&&day.toISOString().slice(0,10)===match[1];
}

function validLocalTime(value){
  if(typeof value!=='string')return false;
  const match=/^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?$/.exec(value);
  return !!match&&Number(match[1])<24&&Number(match[2])<60&&Number(match[3]??0)<60;
}

export function mapLegacyListings(sourceRows,{profiles}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles))return fail('INVALID_LISTING_INPUT');
  const schoolByUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||typeof profile.user_id!=='string'||!UUID.test(profile.user_id)
      ||typeof profile.school_id!=='string'||!profile.school_id.trim()||schoolByUser.has(profile.user_id))return fail('INVALID_LISTING_PROFILES');
    schoolByUser.set(profile.user_id,profile.school_id);
  }
  const ids=new Set(),listings=[];
  for(let index=0;index<sourceRows.length;index++){
    const source=sourceRows[index];
    if(!exact(source,FIELDS)||typeof source.id!=='string'||!UUID.test(source.id)
      ||typeof source.user_id!=='string'||!UUID.test(source.user_id)||typeof source.title!=='string'
      ||source.title.trim().length<1||source.title.length>80||typeof source.description!=='string'
      ||source.description.length<1||source.description.length>1000||!CATEGORIES.has(source.category)
      ||typeof source.price_text!=='string'||source.price_text.length>50
      ||(source.city!==null&&(typeof source.city!=='string'||source.city.length>120||hasControlCharacters(source.city)))
      ||!['active','hidden'].includes(source.status)||!validTimestamp(source.created_at)
      ||typeof source.is_event!=='boolean'||!Number.isSafeInteger(source.max_seats)||source.max_seats<0||source.max_seats>500
      ||(source.is_event?!EVENT_TYPES.has(source.event_type):source.event_type!==null)
      ||!['approved','pending','rejected','manual_review','failed'].includes(source.moderation_status)
      ||!['none','pending','approved','rejected','manual_review','failed'].includes(source.photo_status))return {...fail('INVALID_LISTING_ROW'),row_index:index};
    if(ids.has(source.id))return {...fail('DUPLICATE_LISTING_ID'),row_index:index};
    const ownerSchool=schoolByUser.get(source.user_id);
    if(!ownerSchool)return {...fail('LISTING_OWNER_MISMATCH'),row_index:index};
    if(source.school_id!==null&&source.school_id!==ownerSchool)return {...fail('LISTING_SCHOOL_MISMATCH'),row_index:index};
    if(source.moderation_status!=='approved')return {...fail('LISTING_CONTENT_REVIEW_REQUIRED'),row_index:index};
    if(source.photo_status!=='none'||(source.image_url!==null&&source.image_url!==''))return {...fail('LISTING_MEDIA_RECONCILIATION_REQUIRED'),row_index:index};
    if(source.is_event){
      const date=source.event_date===null?null:new Date(`${source.event_date}T00:00:00.000Z`);
      const validDate=source.event_date===null||(typeof source.event_date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(source.event_date)
        &&Number.isFinite(date?.getTime())&&date.toISOString().slice(0,10)===source.event_date);
      const validCapacity=source.event_type==='limited'
        ?source.max_seats>=1&&source.max_seats<=500
        :source.max_seats===0;
      if(source.category!=='Мероприятия'||!validDate||(source.event_time!==null&&!validLocalTime(source.event_time))||!validCapacity)
        return {...fail('INVALID_LISTING_EVENT_FIELDS'),row_index:index};
    }else if(source.category==='Мероприятия'||source.event_date!==null||source.event_time!==null||source.max_seats!==0)
      return {...fail('LISTING_EVENT_STATE_MISMATCH'),row_index:index};
    ids.add(source.id);
    listings.push(Object.freeze({id:source.id,user_id:source.user_id,school_id:ownerSchool,title:source.title,
      description:source.description,category:source.category,price_text:source.price_text,status:source.status,
      city:source.city,created_at:source.created_at,is_event:source.is_event,event_date:source.event_date??'',
      event_time:source.event_time??'',event_type:source.event_type??'',max_seats:source.max_seats,image_key:'',photo_status:'none'}));
  }
  listings.sort((a,b)=>a.id.localeCompare(b.id));
  return Object.freeze({ok:true,code:'LISTING_MAPPING_READY',listings:Object.freeze(listings),live_import_authorized:false});
}

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');

function parseLegacyListingImageUrl(value,{sourceOrigin,userId}={}){
  if(typeof value!=='string'||value.length>2048||typeof sourceOrigin!=='string'||typeof userId!=='string')return null;
  let base,url;
  try{base=new URL(sourceOrigin);url=new URL(value);}catch{return null;}
  if(base.protocol!=='https:'||url.protocol!=='https:'||url.origin!==base.origin||url.search||url.hash||url.username||url.password)return null;
  for(const bucket of ['listings-images','listing-images']){
    const marker=`/storage/v1/object/public/${bucket}/`;
    if(!url.pathname.startsWith(marker))continue;
    let key;
    try{key=decodeURIComponent(url.pathname.slice(marker.length));}catch{return null;}
    const safeParts=key.split('/');
    if(key.length>512||key.includes('\\')||safeParts.some(part=>!part||part==='.'||part==='..'||/[\u0000-\u001f\u007f]/.test(part)))return null;
    const ownerScoped=bucket==='listings-images'
      ?safeParts.length===1&&new RegExp(`^listing_${userId}_${UUID_PART}\\.(?:jpe?g|png|webp)$`,'i').test(key)
      :safeParts[0]===userId&&safeParts.length>=2&&safeParts.length<=8&&/\.(?:jpe?g|png|webp)$/i.test(safeParts.at(-1));
    if(ownerScoped)return {bucket,key};
    return null;
  }
  return null;
}

function safeTargetKey(value,userId){
  return typeof value==='string'&&new RegExp(`^pending/${userId}/${UUID_PART}\\.webp$`,'i').test(value);
}

function parseListingQueueImage(row){
  if(typeof row?.user_id!=='string'||!UUID.test(row.user_id)||typeof row.image_path!=='string'||row.image_path.length>512)return null;
  const pattern=new RegExp(`^${row.user_id}/listing_${row.user_id}_[a-z0-9-]{1,50}\\.(?:jpg|png|webp)$`,'i');
  return pattern.test(row.image_path)?{bucket:'listing-images-pending',key:row.image_path}:null;
}

function validListingQueueRows(queueRows,sourceRows){
  if(!Array.isArray(queueRows)||queueRows.length>10000)return null;
  const sourceById=new Map(sourceRows.map(row=>[row?.id,row]));
  const queueByListing=new Map();
  for(const row of queueRows){
    if(!exact(row,LISTING_QUEUE_PROJECTION)||typeof row.listing_id!=='string'||!UUID.test(row.listing_id)
        ||typeof row.user_id!=='string'||!UUID.test(row.user_id)||!LISTING_QUEUE_STATES.has(row.status)
        ||typeof row.created_at!=='string'||!validTimestamp(row.created_at)||queueByListing.has(row.listing_id))return null;
    const listing=sourceById.get(row.listing_id);
    if(!listing||listing.user_id!==row.user_id||!parseListingQueueImage(row))return null;
    queueByListing.set(row.listing_id,row);
  }
  return queueByListing;
}

// Copies only validated owner-scoped legacy images. Target copies stay private,
// hidden and pending fresh RU moderation. Stable per-listing keys permit retry.
export async function mapLegacyListingsWithMedia(sourceRows,{profiles,sourceOrigin,readSourceObject,mediaStore,imageReviewQueue=[],maxTotalBytes=MAX_LISTING_IMAGE_TOTAL_BYTES}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles)
      ||typeof readSourceObject!=='function'||typeof mediaStore?.put!=='function'
      ||typeof mediaStore?.get!=='function'||typeof mediaStore?.delete!=='function'
      ||!Number.isSafeInteger(maxTotalBytes)||maxTotalBytes<1||maxTotalBytes>10000*MAX_SOURCE_IMAGE_BYTES)return fail('INVALID_LISTING_MEDIA_INPUT');
  const queueByListing=validListingQueueRows(imageReviewQueue,sourceRows);
  if(!queueByListing)return fail('INVALID_LISTING_IMAGE_QUEUE');
  let origin;
  try{const parsed=new URL(sourceOrigin);if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.pathname!=='/'||parsed.search||parsed.hash)return fail('INVALID_LISTING_MEDIA_ORIGIN');origin=parsed.origin;}
  catch{return fail('INVALID_LISTING_MEDIA_ORIGIN');}
  // Do not erase malformed source references while validating text fields.
  if(sourceRows.some(row=>row?.image_url!==null&&typeof row?.image_url!=='string'))
    return fail('INVALID_LISTING_IMAGE_REFERENCE');
  const imageCount=sourceRows.reduce((n,row)=>n+(typeof row?.image_url==='string'&&row.image_url||row?.photo_status!=='none'?1:0),0);
  const withoutImages=sourceRows.map(row=>row&&typeof row==='object'&&!Array.isArray(row)?{...row,image_url:null,photo_status:'none'}:row);
  const base=mapLegacyListings(withoutImages,{profiles});
  if(!base.ok)return base;
  const sourceRefs=new Map(),keys=new Set();
  for(const row of sourceRows){
    const queue=queueByListing.get(row.id),hasPublicUrl=typeof row.image_url==='string'&&row.image_url!=='';
    if(row.moderation_status!=='approved')return fail('LISTING_CONTENT_REVIEW_REQUIRED');
    if(row.photo_status==='none'&&!hasPublicUrl){if(queue)return fail('LISTING_MEDIA_RECONCILIATION_REQUIRED');continue;}
    if(hasPublicUrl){
      if(row.photo_status!=='approved'||(queue&&queue.status!=='approved'))return fail('LISTING_MEDIA_RECONCILIATION_REQUIRED');
      const sourceObject=parseLegacyListingImageUrl(row.image_url,{sourceOrigin:origin,userId:row.user_id});
      if(!sourceObject)return fail('INVALID_LISTING_IMAGE_REFERENCE');
      if(keys.has(`${sourceObject.bucket}/${sourceObject.key}`))return fail('INVALID_LISTING_IMAGE_REFERENCE');
      keys.add(`${sourceObject.bucket}/${sourceObject.key}`);sourceRefs.set(row.id,{sourceObject,queue});
      continue;
    }
    if(!['pending','rejected','manual_review','failed','approved'].includes(row.photo_status)||!queue)
      return fail('LISTING_MEDIA_RECONCILIATION_REQUIRED');
    const queueState=queue.status==='queued'||queue.status==='processing'||queue.status==='retry'?'pending':queue.status;
    if(queueState!==row.photo_status)return fail('LISTING_MEDIA_RECONCILIATION_REQUIRED');
    const sourceObject=parseListingQueueImage(queue);
    if(!sourceObject||keys.has(`${sourceObject.bucket}/${sourceObject.key}`))return fail('INVALID_LISTING_IMAGE_REFERENCE');
    keys.add(`${sourceObject.bucket}/${sourceObject.key}`);sourceRefs.set(row.id,{sourceObject,queue});
  }
  if(!imageCount)return Object.freeze({...base,listings:base.listings,listing_media:Object.freeze([]),live_import_authorized:false});
  // Check references globally before copying. Stream one object at a time
  // and retain the explicit total byte budget for the entire export.
  const uploaded=[],targetKeys=new Set();let totalBytes=0,unknownCreatedObjects=0;
  try{
    const mapped=base.listings.map(row=>({...row}));
    const listingMedia=[],mappedById=new Map(mapped.map(row=>[row.id,row]));
    for(const source of sourceRows){
      const sourceRef=sourceRefs.get(source.id);if(!sourceRef)continue;
      const {sourceObject:sourceObjectRef,queue}=sourceRef;
      const object=await readSourceObject({bucket:sourceObjectRef.bucket,key:sourceObjectRef.key,userId:source.user_id});
      if(!object||Object.keys(object).length!==2||!Object.hasOwn(object,'bytes')||!Object.hasOwn(object,'contentType')
          ||!Buffer.isBuffer(object.bytes)||object.bytes.length<1||object.bytes.length>MAX_SOURCE_IMAGE_BYTES
          ||!IMAGE_MIME_TYPES.has(object.contentType))throw Error('invalid source listing image');
      totalBytes+=object.bytes.length;if(totalBytes>maxTotalBytes)throw Error('listing image byte budget exceeded');
      const sourceSha256=sha256(object.bytes);
      const idempotencyKey=createHmac('sha256','fam-ru-listing-migration-v1').update(source.id).digest('hex').slice(0,32);
      const stored=await mediaStore.put({userId:source.user_id,bytes:object.bytes,contentType:object.contentType,
        maxBytes:MAX_SOURCE_IMAGE_BYTES,idempotencyKey,sourceSha256});
      // A store may create an object and then return an invalid response.
      // Track only owner-scoped keys for cleanup, and surface unknown creations.
      if(stored?.created===true){
        if(safeTargetKey(stored.key,source.user_id))uploaded.push({key:stored.key,created:true});
        else unknownCreatedObjects++;
      }
      if(!stored||!safeTargetKey(stored.key,source.user_id)||stored.contentType!=='image/webp'
          ||!Number.isSafeInteger(stored.bytes)||stored.bytes<1||stored.bytes>2*1024*1024
          ||typeof stored.sha256!=='string'||!/^[a-f0-9]{64}$/.test(stored.sha256)||stored.sourceSha256!==sourceSha256)
        throw Error('invalid target listing image');
      if(targetKeys.has(stored.key))throw Error('duplicate target listing image');
      targetKeys.add(stored.key);
      if(stored.readbackVerified!==true){
        const readback=await mediaStore.get(stored.key);
        if(!Buffer.isBuffer(readback)||readback.length!==stored.bytes||sha256(readback)!==stored.sha256)throw Error('target listing image readback mismatch');
      }
      const mappedRow=mappedById.get(source.id);
      mappedRow.image_key=stored.key;mappedRow.photo_status='pending';mappedRow.status='hidden';
      listingMedia.push(Object.freeze({listing_id:source.id,user_id:source.user_id,image_key:stored.key,
        source_sha256:sourceSha256,target_sha256:stored.sha256,byte_length:stored.bytes,
        source_review_status:queue?.status??'approved',source_review_created_at:queue?.created_at??null}));
    }
    return Object.freeze({...base,code:'LISTING_MEDIA_MAPPING_READY',listings:Object.freeze(mapped.map(Object.freeze)),
      listing_media:Object.freeze(listingMedia.sort((a,b)=>a.listing_id.localeCompare(b.listing_id))),live_import_authorized:false});
  }catch{
    const leftovers=[];
    for(const item of uploaded.reverse())if(item.created)try{await mediaStore.delete(item.key);}catch{leftovers.push(item);}
    return Object.freeze({...fail(leftovers.length+unknownCreatedObjects?'LISTING_MEDIA_CLEANUP_REQUIRED':'LISTING_MEDIA_TRANSFER_FAILED'),
      orphaned_object_count:leftovers.length+unknownCreatedObjects});
  }
}
