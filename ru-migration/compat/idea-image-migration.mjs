import { createHash, createHmac } from 'node:crypto';

// Copies only owner-scoped legacy idea images. All RU copies remain private and
// pending a fresh local review; this module never authorizes a live import.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_PART=UUID.source.slice(1,-1);
const MIME_EXT=new Map([['jpg','image/jpeg'],['png','image/png'],['webp','image/webp']]);
const MAX_SOURCE_IMAGE_BYTES=2*1024*1024;
const MAX_BATCH_BYTES=32*1024*1024;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const digestText=value=>createHash('sha256').update(value,'utf8').digest('hex');
const fail=code=>Object.freeze({ok:false,code,live_import_authorized:false});
const exact=(row,fields)=>row!==null&&typeof row==='object'&&!Array.isArray(row)
  &&Object.keys(row).length===fields.length&&fields.every(field=>Object.hasOwn(row,field));

function parseIdeaImagePath(value,userId){
  if(typeof value!=='string'||value.length>256||value.includes('\\')||/[\u0000-\u001f\u007f]/.test(value))return null;
  const match=new RegExp(`^${userId}/idea_${UUID_PART}\\.(jpg|jpeg|png|webp)$`,'i').exec(value);
  return match?{bucket:'idea-images',key:value,extension:match[1].toLowerCase()}:null;
}

function safeTargetKey(value,userId){
  return typeof value==='string'&&new RegExp(`^pending/${userId}/${UUID_PART}\\.webp$`,'i').test(value);
}

export async function mapLegacyIdeaImages(sourceIdeas,{profiles,readSourceObject,mediaStore,maxTotalBytes=MAX_BATCH_BYTES}={}){
  if(!Array.isArray(sourceIdeas)||sourceIdeas.length>10000||!Array.isArray(profiles)
      ||typeof readSourceObject!=='function'||typeof mediaStore?.put!=='function'
      ||typeof mediaStore?.get!=='function'||typeof mediaStore?.delete!=='function'
      ||!Number.isSafeInteger(maxTotalBytes)||maxTotalBytes<1||maxTotalBytes>30000*MAX_SOURCE_IMAGE_BYTES)return fail('INVALID_IDEA_IMAGE_INPUT');
  const schoolByUser=new Map();
  for(const profile of profiles){
    if(!exact(profile,['user_id','school_id'])||!UUID.test(profile.user_id)
        ||typeof profile.school_id!=='string'||!profile.school_id.trim()||schoolByUser.has(profile.user_id))return fail('INVALID_IDEA_IMAGE_PROFILES');
    schoolByUser.set(profile.user_id,profile.school_id);
  }
  const ideaIds=new Set(),sourceKeys=new Set(),refs=[];
  for(const idea of sourceIdeas){
    const hasReviewStatus=idea&&Object.hasOwn(idea,'ai_status');
    if(!exact(idea,hasReviewStatus?['id','user_id','school_id','created_at','image_paths','ai_status']
        :['id','user_id','school_id','created_at','image_paths'])||!UUID.test(idea.id)||!UUID.test(idea.user_id)
        ||typeof idea.school_id!=='string'||!idea.school_id.trim()||typeof idea.created_at!=='string'
        ||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(idea.created_at)
        ||!Number.isFinite(Date.parse(idea.created_at))||!Array.isArray(idea.image_paths)||idea.image_paths.length>3
        ||(hasReviewStatus&&!['pending','rejected'].includes(idea.ai_status))
        ||ideaIds.has(idea.id)||schoolByUser.get(idea.user_id)!==idea.school_id)return fail('INVALID_IDEA_IMAGE_ROW');
    ideaIds.add(idea.id);
    for(let imageIndex=0;imageIndex<idea.image_paths.length;imageIndex++){
      const source=parseIdeaImagePath(idea.image_paths[imageIndex],idea.user_id);
      if(!source||sourceKeys.has(source.key))return fail('INVALID_IDEA_IMAGE_REFERENCE');
      sourceKeys.add(source.key);refs.push({idea,source,imageIndex});
    }
  }
  if(!refs.length)return Object.freeze({ok:true,code:'IDEA_IMAGE_MAPPING_READY',idea_images:Object.freeze([]),
    pending_media:Object.freeze([]),idea_review_states:Object.freeze([]),image_integrity:Object.freeze([]),live_import_authorized:false});

  const uploaded=[];let totalBytes=0;let unknownCreatedObjects=0;
  try{
    const ideaImages=[],pendingMedia=[],imageIntegrity=[];
    const ideasWithImages=new Set(refs.map(({idea})=>idea.id));
    for(const {idea,source,imageIndex} of refs){
      const object=await readSourceObject({bucket:source.bucket,key:source.key,userId:idea.user_id});
      if(!exact(object,['bytes','contentType'])||!Buffer.isBuffer(object.bytes)||object.bytes.length<1
          ||object.bytes.length>MAX_SOURCE_IMAGE_BYTES||MIME_EXT.get(source.extension)!==object.contentType)
        throw new Error('invalid source idea image');
      totalBytes+=object.bytes.length;if(totalBytes>maxTotalBytes)throw new Error('idea image batch exceeds byte limit');
      const sourceSha256=digest(object.bytes);
      const idempotencyKey=createHmac('sha256','fam-ru-idea-image-migration-v1')
        .update(`${idea.id}\0${imageIndex}\0${source.key}`).digest('hex').slice(0,32);
      const stored=await mediaStore.put({userId:idea.user_id,bytes:object.bytes,contentType:object.contentType,
        maxBytes:MAX_SOURCE_IMAGE_BYTES,idempotencyKey,sourceSha256});
      // Record a newly-created, safely-owned key before validating other response fields.
      if(stored?.created===true){
        if(safeTargetKey(stored.key,idea.user_id))uploaded.push({key:stored.key,created:true});
        else unknownCreatedObjects++;
      }
      if(!stored||!safeTargetKey(stored.key,idea.user_id)||stored.contentType!=='image/webp'
          ||!Number.isSafeInteger(stored.bytes)||stored.bytes<1||stored.bytes>MAX_SOURCE_IMAGE_BYTES
          ||typeof stored.sha256!=='string'||!/^[a-f0-9]{64}$/.test(stored.sha256)||stored.sourceSha256!==sourceSha256)
        throw new Error('invalid target idea image');
      if(stored.readbackVerified!==true){
        const readback=await mediaStore.get(stored.key);
        if(!Buffer.isBuffer(readback)||readback.length!==stored.bytes||digest(readback)!==stored.sha256)
          throw new Error('target idea image readback mismatch');
      }
      ideaImages.push(Object.freeze({idea_id:idea.id,image_index:imageIndex,object_key:stored.key,
        user_id:idea.user_id,school_id:idea.school_id,created_at:idea.created_at}));
      imageIntegrity.push(Object.freeze({idea_id:idea.id,image_index:imageIndex,object_key:stored.key,
        source_key_sha256:digestText(source.key),source_sha256:sourceSha256,
        target_sha256:stored.sha256,byte_length:stored.bytes}));
      pendingMedia.push(Object.freeze({object_key:stored.key,user_id:idea.user_id,created_at:idea.created_at,
        status:'linked',claim_token:'',claim_until:idea.created_at}));
    }
    const ideaReviewStates=sourceIdeas.filter(idea=>ideasWithImages.has(idea.id))
      .map(idea=>Object.freeze({idea_id:idea.id,image_status:'pending',
        ai_status:idea.ai_status==='rejected'?'rejected':'pending'}));
    return Object.freeze({ok:true,code:'IDEA_IMAGE_MAPPING_READY',idea_images:Object.freeze(ideaImages),
      pending_media:Object.freeze(pendingMedia),idea_review_states:Object.freeze(ideaReviewStates),
      image_integrity:Object.freeze(imageIntegrity),live_import_authorized:false});
  }catch{
    let orphaned=unknownCreatedObjects;
    for(const item of uploaded.reverse())if(item.created)try{await mediaStore.delete(item.key);}catch{orphaned++;}
    return Object.freeze({...fail(orphaned?'IDEA_IMAGE_CLEANUP_REQUIRED':'IDEA_IMAGE_TRANSFER_FAILED'),orphaned_object_count:orphaned});
  }
}
