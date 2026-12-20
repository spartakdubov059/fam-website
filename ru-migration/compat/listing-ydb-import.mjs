const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CATEGORIES=new Set(['Вещи','Услуги','Творчество','Учёба','Мероприятия']);
const EVENT_TYPES=new Set(['open','request','limited']);
const MEDIA_REVIEW_STATES=new Set(['queued','processing','retry','approved','rejected','manual_review','failed']);
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));
const FIELDS=['id','user_id','school_id','title','description','category','price_text','status','city','created_at',
  'is_event','event_date','event_time','event_type','max_seats','image_key','photo_status'];
const validDate=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
};
const importCodeOf=error=>{
  const seen=new Set();let current=error;
  for(let depth=0;depth<8&&current&&!seen.has(current);depth++,current=current.cause){
    seen.add(current);if(typeof current.importCode==='string')return current.importCode;
  }
  return null;
};
function timestampParameter(value){
  if(typeof value!=='string')throw new TypeError('invalid listing timestamp');
  const match=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match||!Number.isFinite(Date.parse(value)))throw new TypeError('invalid listing timestamp');
  const date=new Date(`${match[1]}T00:00:00.000Z`);
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==match[1])throw new TypeError('invalid listing date');
  const milliseconds=Date.parse(value);
  if(milliseconds<0||milliseconds>=Date.UTC(2106,0,1))throw new TypeError('listing timestamp outside YDB range');
  const fraction=(match[2]??'').padEnd(6,'0');
  return `${new Date(milliseconds).toISOString().slice(0,23)}${fraction.slice(3).padStart(3,'0')}Z`;
}
function prepare(mapped,maxMedia=500){
  const withMedia=mapped?.code==='LISTING_MEDIA_MAPPING_READY'||Object.hasOwn(mapped??{},'listing_media');
  if(!exact(mapped,withMedia?['ok','code','listings','listing_media','live_import_authorized']
      :['ok','code','listings','live_import_authorized'])||mapped.ok!==true
      ||!['LISTING_MAPPING_READY','LISTING_MEDIA_MAPPING_READY'].includes(mapped.code)||mapped.live_import_authorized!==false
      ||!Array.isArray(mapped.listings)||mapped.listings.length>10000)return fail('INVALID_LISTING_IMPORT_PLAN');
  const ids=new Set(),listings=[],mediaByListing=new Map(),mediaKeys=new Set();
  if(withMedia){
    if(!Array.isArray(mapped.listing_media)||mapped.listing_media.length>maxMedia)return fail('INVALID_LISTING_MEDIA_IMPORT_PLAN');
    for(const media of mapped.listing_media){
      if(!exact(media,['listing_id','user_id','image_key','source_sha256','target_sha256','byte_length','source_review_status','source_review_created_at'])
          ||typeof media.listing_id!=='string'||!UUID.test(media.listing_id)
          ||typeof media.user_id!=='string'||!UUID.test(media.user_id)
          ||typeof media.image_key!=='string'||!new RegExp(`^pending/${media.user_id}/${UUID.source.slice(1,-1)}\\.webp$`,'i').test(media.image_key)
          ||typeof media.source_sha256!=='string'||!/^[a-f0-9]{64}$/.test(media.source_sha256)
          ||typeof media.target_sha256!=='string'||!/^[a-f0-9]{64}$/.test(media.target_sha256)
          ||!Number.isSafeInteger(media.byte_length)||media.byte_length<1||media.byte_length>2*1024*1024
          ||!MEDIA_REVIEW_STATES.has(media.source_review_status)
          ||(media.source_review_created_at!==null&&typeof media.source_review_created_at!=='string')
          ||mediaByListing.has(media.listing_id)||mediaKeys.has(media.image_key))return fail('INVALID_LISTING_MEDIA_IMPORT_ROW');
      try{if(media.source_review_created_at!==null)timestampParameter(media.source_review_created_at);}catch{return fail('INVALID_LISTING_MEDIA_IMPORT_ROW');}
      mediaKeys.add(media.image_key);mediaByListing.set(media.listing_id,Object.freeze({...media}));
    }
  }
  for(const row of mapped.listings){
    if(!exact(row,FIELDS)||![row.id,row.user_id].every(value=>typeof value==='string'&&UUID.test(value))
        ||typeof row.school_id!=='string'||!row.school_id.trim()||row.school_id.length>200
        ||typeof row.title!=='string'||row.title.trim().length<1||row.title.length>80
        ||typeof row.description!=='string'||row.description.length<1||row.description.length>1000
        ||!CATEGORIES.has(row.category)||typeof row.price_text!=='string'||row.price_text.length>50
        ||!['active','hidden'].includes(row.status)||(row.city!==null&&(typeof row.city!=='string'||row.city.length>120))
        ||typeof row.is_event!=='boolean'||!Number.isSafeInteger(row.max_seats)||row.max_seats<0||row.max_seats>500
        ||(row.is_event?(!EVENT_TYPES.has(row.event_type)||row.category!=='Мероприятия'
          ||(row.event_date!==''&&!validDate(row.event_date))
          ||(row.event_time!==''&&!/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(row.event_time))
          ||(row.event_type==='limited'?row.max_seats<1:row.max_seats!==0))
          :(row.event_date!==''||row.event_time!==''||row.event_type!==''||row.max_seats!==0||row.category==='Мероприятия')))
      return fail('INVALID_LISTING_IMPORT_ROW');
    const media=mediaByListing.get(row.id);
    if(media){
      if(media.user_id!==row.user_id||media.image_key!==row.image_key||row.photo_status!=='pending'||row.status!=='hidden')
        return fail('LISTING_MEDIA_IMPORT_RELATION_MISMATCH');
    }else if(row.image_key!==''||row.photo_status!=='none')return fail('INVALID_LISTING_IMPORT_ROW');
    try{timestampParameter(row.created_at);}catch{return fail('INVALID_LISTING_IMPORT_ROW');}
    if(ids.has(row.id))return fail('DUPLICATE_LISTING_IMPORT_ID');
    ids.add(row.id);listings.push(Object.freeze({...row}));
  }
  listings.sort((a,b)=>a.id.localeCompare(b.id));
  if(withMedia&&[...mediaByListing.keys()].some(id=>!ids.has(id)))return fail('LISTING_MEDIA_IMPORT_RELATION_MISMATCH');
  return {ok:true,listings,mediaByListing};
}

// Text-only and reconciled-media plans are committed together. Photo-bearing
// listings remain hidden and pending fresh RU moderation.
export function createListingYdbImporter(sql){
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid listing query result');return result[0];};
  return Object.freeze({async importBatch(mapped){
    const plan=prepare(mapped);if(!plan.ok)return plan;
    if(!plan.listings.length)return fail('EMPTY_LISTING_IMPORT');
    const abort=code=>{const error=new Error(code);error.importCode=code;throw error;};
    if(plan.mediaByListing.size){
      try{await sql.begin(async tx=>{
        for(const [listingId,media] of plan.mediaByListing){
          const listing=plan.listings.find(row=>row.id===listingId);
          const users=rows(await tx`SELECT user_id,school_id FROM fam_user_profiles WHERE user_id = ${media.user_id} LIMIT 2;`);
          if(users.length!==1||users[0].school_id!==listing.school_id)abort('LISTING_MEDIA_TARGET_USER_MISSING_OR_AMBIGUOUS');
          const existing=rows(await tx`SELECT user_id,status FROM fam_pending_media WHERE object_key = ${media.image_key} LIMIT 2;`);
          if(existing.length>1||(existing.length===1&&(existing[0].user_id!==media.user_id
              ||!['pending','linked'].includes(existing[0].status))))abort('LISTING_MEDIA_TARGET_CONFLICT');
          const listingRefs=rows(await tx`SELECT id FROM fam_listings WHERE image_key = ${media.image_key} LIMIT 2;`);
          const ideaRefs=rows(await tx`SELECT idea_id FROM fam_idea_images WHERE object_key = ${media.image_key} LIMIT 1;`);
          const avatarRefs=rows(await tx`SELECT id FROM fam_avatar_reviews WHERE image_key = ${media.image_key} LIMIT 1;`);
          if(listingRefs.some(ref=>ref.id!==listingId)||ideaRefs.length||avatarRefs.length
              ||(existing.length===1&&existing[0].status==='linked'&&!listingRefs.some(ref=>ref.id===listingId)))
            abort('LISTING_MEDIA_TARGET_CONFLICT');
          if(!existing.length)await tx`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
            VALUES (${media.image_key},${media.user_id},CurrentUtcTimestamp(),'pending','',CurrentUtcTimestamp());`;
        }
      });}catch(error){
        return {...fail(importCodeOf(error)??'LISTING_MEDIA_STAGE_FAILED'),orphaned_image_keys:[...plan.mediaByListing.values()].map(item=>item.image_key)};
      }
    }
    try{return await sql.begin(async tx=>{
      let inserted=0,unchanged=0;
      for(const row of plan.listings){
        const users=rows(await tx`SELECT user_id,school_id FROM fam_user_profiles WHERE user_id = ${row.user_id} LIMIT 2;`);
        if(users.length!==1)abort('LISTING_TARGET_USER_MISSING_OR_AMBIGUOUS');
        if(users[0].school_id!==row.school_id)abort('LISTING_TARGET_SCHOOL_MISMATCH');
        const existing=rows(await tx`SELECT id FROM fam_listings WHERE id = ${row.id} LIMIT 2;`);
        if(existing.length>1)abort('LISTING_TARGET_DUPLICATE');
        const createdAt=timestampParameter(row.created_at);
        if(existing.length===1){
          const matches=rows(await tx`SELECT user_id = ${row.user_id} AS exact_user,
            school_id = ${row.school_id} AS exact_school,title = ${row.title} AS exact_title,
            description = ${row.description} AS exact_description,category = ${row.category} AS exact_category,
            price_text = ${row.price_text} AS exact_price,status = ${row.status} AS exact_status,
            city IS NULL AS city_is_null,is_event = ${row.is_event} AS exact_event,
            event_date = ${row.event_date} AS exact_event_date,event_time = ${row.event_time} AS exact_event_time,
            event_type = ${row.event_type} AS exact_event_type,max_seats = Unwrap(CAST(${row.max_seats} AS Uint32)) AS exact_seats,
            image_key = ${row.image_key} AS exact_image,photo_status = ${row.photo_status} AS exact_photo,
            created_at = CAST(${createdAt} AS Timestamp) AS exact_created
            FROM fam_listings WHERE id = ${row.id} LIMIT 2;`);
          const cityMatch=row.city===null
            ?rows(await tx`SELECT city IS NULL AS exact_city FROM fam_listings WHERE id = ${row.id} LIMIT 2;`)
            :rows(await tx`SELECT city = ${row.city} AS exact_city FROM fam_listings WHERE id = ${row.id} LIMIT 2;`);
          if(matches.length!==1||cityMatch.length!==1||cityMatch[0].exact_city!==true
              ||Object.entries(matches[0]).some(([key,value])=>
                key==='city_is_null'?value!==(row.city===null):value!==true))
            abort('LISTING_TARGET_CONFLICT');
          const media=plan.mediaByListing.get(row.id);
          if(media)await linkListingMedia(tx,rows,row,media,abort);
          unchanged++;continue;
        }
        await tx`INSERT INTO fam_listings (id,user_id,school_id,title,description,category,price_text,is_event,event_date,event_time,event_type,max_seats,image_key,photo_status,status,created_at,city)
          VALUES (${row.id},${row.user_id},${row.school_id},${row.title},${row.description},${row.category},${row.price_text},${row.is_event},${row.event_date},${row.event_time},${row.event_type},Unwrap(CAST(${row.max_seats} AS Uint32)),${row.image_key},${row.photo_status},${row.status},Unwrap(CAST(${createdAt} AS Timestamp)),IF(${row.city===null},CAST(NULL AS Utf8?),CAST(${row.city??''} AS Utf8?)));`;
        const media=plan.mediaByListing.get(row.id);
        if(media)await linkListingMedia(tx,rows,row,media,abort);
        inserted++;
      }
      return {ok:true,code:'LISTING_BATCH_IMPORTED',inserted,unchanged,media_linked:plan.mediaByListing.size,live_import_authorized:false};
    });}catch(error){
      const result=fail(importCodeOf(error)??'LISTING_IMPORT_ROLLED_BACK');
      return plan.mediaByListing.size?{...result,staged_image_keys:[...plan.mediaByListing.values()].map(item=>item.image_key)}:result;
    }
  }});
}

async function linkListingMedia(tx,rows,listing,media,abort){
  const existing=rows(await tx`SELECT user_id,status FROM fam_pending_media WHERE object_key = ${media.image_key} LIMIT 2;`);
  if(existing.length>1)abort('LISTING_MEDIA_TARGET_DUPLICATE');
  const listingRefs=rows(await tx`SELECT id FROM fam_listings WHERE image_key = ${media.image_key} LIMIT 2;`);
  const ideaRefs=rows(await tx`SELECT idea_id FROM fam_idea_images WHERE object_key = ${media.image_key} LIMIT 1;`);
  const avatarRefs=rows(await tx`SELECT id FROM fam_avatar_reviews WHERE image_key = ${media.image_key} LIMIT 1;`);
  if(ideaRefs.length||avatarRefs.length||listingRefs.some(ref=>ref.id!==listing.id))abort('LISTING_MEDIA_TARGET_CONFLICT');
  if(existing.length===1){
    if(existing[0].user_id!==listing.user_id||!['pending','linked'].includes(existing[0].status))abort('LISTING_MEDIA_TARGET_CONFLICT');
    if(existing[0].status==='pending')await tx`UPDATE fam_pending_media SET status = 'linked',claim_token = '',claim_until = CurrentUtcTimestamp()
      WHERE object_key = ${media.image_key} AND user_id = ${listing.user_id} AND status = 'pending';`;
  }else{
    await tx`INSERT INTO fam_pending_media (object_key,user_id,created_at,status,claim_token,claim_until)
      VALUES (${media.image_key},${listing.user_id},Unwrap(CAST(${timestampParameter(listing.created_at)} AS Timestamp)),'linked','',CurrentUtcTimestamp());`;
  }
  const confirmed=rows(await tx`SELECT user_id,status FROM fam_pending_media WHERE object_key = ${media.image_key} LIMIT 2;`);
  if(confirmed.length!==1||confirmed[0].user_id!==listing.user_id||confirmed[0].status!=='linked')
    throw Error('listing media link postcondition failed');
}

export {timestampParameter as toYdbListingTimestamp};

// Full-plan validation is used only before splitting into bounded transactions.
export const validateListingImportPlan = mapped => prepare(mapped,10000);
