import { createHash } from 'node:crypto';
// Offline mapper for explicitly reviewed legacy messages. It reads no source,
// writes no target rows, and never authorizes live import. The review manifest
// must come from a separate content review. A digest binds the decision to
// row contents but does not prove reviewer authority or authorize live import.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIELDS=Object.freeze(['id','sender_id','receiver_id','listing_id','body','is_read','created_at']);
const REVIEW_FIELDS=Object.freeze(['source_id','source_sha256','decision']);
const TIMESTAMP=/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(value,fields)=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  &&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field));
export function legacyMessageReviewDigest(row){
  if(!exact(row,FIELDS))throw new TypeError('invalid legacy message row');
  return createHash('sha256').update(JSON.stringify(FIELDS.map(field=>[field,row[field]]))).digest('hex');
}

function validTimestamp(value){
  if(typeof value!=='string')return false;
  const match=TIMESTAMP.exec(value);
  if(!match)return false;
  const day=new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(Date.parse(value))&&Number.isFinite(day.getTime())&&day.toISOString().slice(0,10)===match[1];
}

export function mapLegacyMessages(sourceRows,{profiles,listings,reviewManifest,orphanListingReviews=[]}={}){
  if(!Array.isArray(sourceRows)||sourceRows.length>10000||!Array.isArray(profiles)||!Array.isArray(listings)
      ||!Array.isArray(reviewManifest)||reviewManifest.length>10000)return fail('INVALID_MESSAGE_INPUT');
  const reviewed=new Map();
  for(const entry of reviewManifest){
    if(!exact(entry,REVIEW_FIELDS)||typeof entry.source_id!=='string'||!UUID.test(entry.source_id)
        ||typeof entry.source_sha256!=='string'||!/^[a-f0-9]{64}$/.test(entry.source_sha256)
        ||entry.decision!=='approved'||reviewed.has(entry.source_id))return fail('INVALID_MESSAGE_REVIEW_MANIFEST');
    reviewed.set(entry.source_id,entry.source_sha256);
  }
  const schoolByUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||typeof profile.user_id!=='string'||!UUID.test(profile.user_id)
        ||typeof profile.school_id!=='string'||!profile.school_id.trim()||schoolByUser.has(profile.user_id))return fail('INVALID_MESSAGE_PROFILES');
    schoolByUser.set(profile.user_id,profile.school_id);
  }
  const listingById=new Map();
  for(const listing of listings){
    if(!exact(listing,['listing_id','owner_id','school_id'])||typeof listing.listing_id!=='string'||!UUID.test(listing.listing_id)
        ||typeof listing.owner_id!=='string'||!UUID.test(listing.owner_id)||typeof listing.school_id!=='string'
        ||!listing.school_id.trim()||listingById.has(listing.listing_id))return fail('INVALID_MESSAGE_LISTINGS');
    listingById.set(listing.listing_id,listing);
  }
  if(!Array.isArray(orphanListingReviews)||orphanListingReviews.length>10000)return fail('INVALID_ORPHAN_LISTING_REVIEW');
  const orphanReviews=new Map(),usedOrphans=[];
  for(const entry of orphanListingReviews){
    if(!exact(entry,['source_id','source_sha256','listing_id','school_id','decision'])
        ||!UUID.test(entry.source_id)||!UUID.test(entry.listing_id)||typeof entry.school_id!=='string'||!entry.school_id.trim()
        ||!/^[a-f0-9]{64}$/.test(entry.source_sha256)||entry.decision!=='retain_historical_reference'
        ||orphanReviews.has(entry.source_id))return fail('INVALID_ORPHAN_LISTING_REVIEW');
    orphanReviews.set(entry.source_id,entry);
  }
  const ids=new Set(),rows=[];
  for(let index=0;index<sourceRows.length;index++){
    const source=sourceRows[index];
    if(!exact(source,FIELDS)||typeof source.id!=='string'||!UUID.test(source.id)
        ||(source.sender_id!==null&&(typeof source.sender_id!=='string'||!UUID.test(source.sender_id)))
        ||(source.receiver_id!==null&&(typeof source.receiver_id!=='string'||!UUID.test(source.receiver_id)))
        ||(source.sender_id===null&&source.receiver_id===null)
        ||(source.listing_id!==null&&(typeof source.listing_id!=='string'||!UUID.test(source.listing_id)))
        ||typeof source.body!=='string'||source.body.trim().length<1||source.body.length>1000
        ||typeof source.is_read!=='boolean'||!validTimestamp(source.created_at))return {...fail('INVALID_MESSAGE_ROW'),row_index:index};
    const reviewedDigest=reviewed.get(source.id);
    if(!reviewedDigest)return {...fail('MESSAGE_REVIEW_REQUIRED'),row_index:index};
    if(reviewedDigest!==legacyMessageReviewDigest(source))return {...fail('MESSAGE_REVIEW_CONTENT_MISMATCH'),row_index:index};
    if(ids.has(source.id))return {...fail('DUPLICATE_MESSAGE_ID'),row_index:index};
    if(source.sender_id!==null&&source.sender_id===source.receiver_id)return {...fail('MESSAGE_SELF_LINK'),row_index:index};
    const senderSchool=source.sender_id===null?null:schoolByUser.get(source.sender_id);
    const receiverSchool=source.receiver_id===null?null:schoolByUser.get(source.receiver_id);
    const schoolId=senderSchool??receiverSchool;
    if(!schoolId||(senderSchool!==null&&receiverSchool!==null&&senderSchool!==receiverSchool))
      return {...fail('MESSAGE_PARTICIPANT_SCOPE_MISMATCH'),row_index:index};
    if(source.listing_id!==null){
      const listing=listingById.get(source.listing_id);
      if(!listing){
        const review=orphanReviews.get(source.id);
        if(!review||review.source_sha256!==reviewedDigest||review.listing_id!==source.listing_id||review.school_id!==schoolId)
          return {...fail('MESSAGE_LISTING_SCOPE_MISMATCH'),row_index:index};
        usedOrphans.push(Object.freeze({...review}));
      }else if(listing.school_id!==schoolId||![source.sender_id,source.receiver_id].includes(listing.owner_id)
          ||orphanReviews.has(source.id))return {...fail('MESSAGE_LISTING_SCOPE_MISMATCH'),row_index:index};
    }
    ids.add(source.id);
    rows.push(Object.freeze({...source,school_id:schoolId,listing_id:source.listing_id??''}));
  }
  if(reviewed.size!==sourceRows.length)return fail('INVALID_MESSAGE_REVIEW_MANIFEST');
  if(usedOrphans.length!==orphanReviews.size)return fail('UNUSED_ORPHAN_LISTING_REVIEW');
  rows.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
  return Object.freeze({ok:true,code:'MESSAGE_MAPPING_READY',rows:Object.freeze(rows),
    ...(usedOrphans.length?{orphan_listing_references:Object.freeze(usedOrphans)}:{}),live_import_authorized:false});
}
